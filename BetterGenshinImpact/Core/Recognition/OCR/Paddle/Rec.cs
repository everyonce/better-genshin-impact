using BetterGenshinImpact.Core.Recognition.OCR.Engine.data;
using BetterGenshinImpact.Core.Recognition.OCR.Engine;
using BetterGenshinImpact.Core.Recognition.ONNX;
using Microsoft.ML.OnnxRuntime.Tensors;
using OpenCvSharp;
using System.Buffers;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System;
using TensorPrimitives = System.Numerics.Tensors.TensorPrimitives;

namespace BetterGenshinImpact.Core.Recognition.OCR.Paddle;

public class Rec : IOcrRecognizer
{
    public Rec(
        BgiOnnxModel model,
        IReadOnlyList<string> labels,
        OcrVersionConfig config,
        BgiOnnxSessionFactory bgiOnnxFactory)
        : this(labels, config, new OrtOcrInferenceSession(bgiOnnxFactory.CreateInferenceSession(model, true)))
    {
        // 按实际模型的输入、输出契约启用 DirectML batch，不依赖模型版本或注册对象。
        // 固定 batch、非兼容张量布局及 CPU（包括强制 OCR 使用 CPU）仍逐行推理。
        _wordWorkers = bgiOnnxFactory.WordWorkers(model);
        if (_wordWorkers > 1)
            _parallelCpu = new(() => new OrtOcrInferenceSession(bgiOnnxFactory.CreateSharedCpuRecognizer(model)));

        EnableBatchInference = bgiOnnxFactory.Runtime.Engine == InferenceDeviceType.DirectML
            && !bgiOnnxFactory.RunsOcrOnCpu(model)
            && _session is OrtOcrInferenceSession onnx && onnx.SupportsBatch(Config.Shape.Height);
    }

    /// <summary>注入任意推理会话（任意后端）的构造入口，预处理与解码完全共用。</summary>
    internal Rec(
        IReadOnlyList<string> labels,
        OcrVersionConfig config,
        IOcrInferenceSession session)
    {
        _labels = labels;
        Config = config;
        _session = session;
    }

    /// <summary>Configured limit on concurrent CPU word recognitions. GPU sessions run serially.</summary>
    private readonly int _wordWorkers = 1;

    /// <summary>Single-threaded ORT session used only for multiword CPU work.</summary>
    private readonly Lazy<IOcrInferenceSession>? _parallelCpu;

    private readonly IOcrInferenceSession _session;
    private readonly IReadOnlyList<string> _labels;
    private readonly OcrVersionConfig Config;

    /// <summary>允许同批文字行合并推理，是否补齐宽度由版本配置决定；关闭时逐行推理。</summary>
    internal bool EnableBatchInference { get; set; }

    private readonly object _sessionLock = new();
    private bool _disposed;

    // _labels = File.ReadAllLines(labelFilePath);

    public void Dispose()
    {
        lock (_sessionLock)
        {
            if (_disposed) return;
            _disposed = true;
            try { _session.Dispose(); }
            finally
            {
                if (_parallelCpu?.IsValueCreated == true) _parallelCpu.Value.Dispose();
            }
        }
    }

    /// <summary>
    ///     Run OCR recognition on multiple images in batches.
    /// </summary>
    /// <param name="srcs">Array of images for OCR recognition.</param>
    /// <param name="batchSize">Size of the batch to run OCR recognition on.</param>
    /// <returns>Array of <see cref="OcrRecognizerResult" /> instances corresponding to OCR recognition results of the images.</returns>
    public OcrRecognizerResult[] Run(Mat[] srcs, int batchSize = 0)
    {
        if (srcs.Length == 0) return [];
        ArgumentOutOfRangeException.ThrowIfNegative(batchSize);
        for (var i = 0; i < srcs.Length; i++)
        {
            if (srcs[i].Empty())
                throw new ArgumentException($"Word image {i} is empty.", nameof(srcs));
        }

        // 多线程推理会出现问题，加锁解决。 Only the CPU preset shares Run between workers.
        // Hold the lock for the whole frame so disposal or another caller waits for the last worker.
        lock (_sessionLock)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (srcs.Length == 1) return [ReadWord(_session, srcs[0])];

            // DirectML 将多行合并后提交给 GPU，默认分组大小不受 CPU 可用逻辑处理器数限制。
            // Eight is the default for DirectML batches. On CPU an explicit batch size caps parallel word reads.
            if (EnableBatchInference)
                return ReadBatches(srcs, batchSize == 0 ? 8 : batchSize);

            var results = new OcrRecognizerResult[srcs.Length];
            var indices = Enumerable.Range(0, srcs.Length);
            var workers = batchSize == 0 ? _wordWorkers : Math.Min(_wordWorkers, batchSize);
            // Health and control crops with up to four words were faster on the regular session.
            if (_parallelCpu == null || workers == 1 || srcs.Length <= 4)
            {
                // Keep the width order used by accelerated providers.
                foreach (var i in indices.OrderBy(i => srcs[i].Width))
                    results[i] = ReadWord(_session, srcs[i]);
            }
            else
            {
                // Start wide words first. Take one at a time so a worker with a short
                // word can pick up another while the others are still reading.
                var order = indices.OrderByDescending(i => ScaledWidth(srcs[i]));
                var words = Partitioner.Create(order, EnumerablePartitionerOptions.NoBuffering);
                var options = new ParallelOptions { MaxDegreeOfParallelism = workers };
                var session = _parallelCpu.Value;
                Parallel.ForEach(words, options, i => { results[i] = ReadWord(session, srcs[i]); });
            }
            return results;
        }
    }

    /// <summary>Recognize one word, using the same scale and decoder as a complete frame.</summary>
    public OcrRecognizerResult Run(Mat src) => Run([src])[0];

    /// <summary>Preserve this word's aspect ratio. Padding it to match its neighbors changes readings.</summary>
    private int ScaledWidth(Mat src) => (int)Math.Ceiling((double)src.Width / src.Height * Config.Shape.Height);

    /// <summary>Normalize this word to the model height without changing its aspect ratio. Release the owner after inference.</summary>
    private Tensor<float> Input(Mat src, out IMemoryOwner<float> owner)
    {
        // Only dispose Mats created in this scope.
        using var converted = src.Channels() switch
        {
            1 => src.CvtColor(ColorConversionCodes.GRAY2BGR),
            3 => null,
            4 => src.CvtColor(ColorConversionCodes.BGRA2BGR),
            var n => throw new ArgumentException($"Expected a grayscale, BGR or BGRA image. Got {n} channels.")
        };
        var shape = new OcrShape(3, ScaledWidth(src), Config.Shape.Height);
        return OcrUtils.ResizeNormImg(converted ?? src, shape, out owner);
    }

    /// <summary>Read one word on the chosen CPU or GPU session.</summary>
    private OcrRecognizerResult ReadWord(IOcrInferenceSession session, Mat src)
    {
        var input = Input(src, out var owner);
        using (owner) return session.Run(input, ReadOutput).Single();
    }

    /// <summary>Restore the original order after batching words of similar width for DirectML.</summary>
    private OcrRecognizerResult[] ReadBatches(Mat[] sources, int batchSize)
    {
        var result = new OcrRecognizerResult[sources.Length];
        var indices = Enumerable.Range(0, sources.Length).OrderBy(i => sources[i].Width);
        foreach (var chunk in indices.Chunk(batchSize))
        {
            var owners = new IMemoryOwner<float>[chunk.Length];
            try
            {
                var inputs = new DenseTensor<float>[chunk.Length];
                for (var i = 0; i < chunk.Length; i++)
                    inputs[i] = (DenseTensor<float>)Input(sources[chunk[i]], out owners[i]);

                // 元数据只保证动态 batch；补零可能改变模型结果，未声明兼容时只合并连续等宽行。
                for (var start = 0; start < inputs.Length;)
                {
                    var end = start + 1;
                    var width = inputs[start].Dimensions[3];
                    while (end < inputs.Length)
                    {
                        var next = inputs[end].Dimensions[3];
                        if (next != width && !Config.AllowBatchPadding) break;
                        width = Math.Max(width, next);
                        end++;
                    }

                    var group = ReadBatch(inputs.AsSpan(start, end - start), width);
                    if (group.Length != end - start)
                        throw new InvalidOperationException("Unexpected number of OCR results.");
                    foreach (var word in group) result[chunk[start++]] = word;
                }
            }
            finally
            {
                foreach (var owner in owners) owner?.Dispose();
            }
        }
        return result;
    }

    /// <summary>Combine normalized inputs for one inference. Right padding is zero.</summary>
    private OcrRecognizerResult[] ReadBatch(ReadOnlySpan<DenseTensor<float>> inputs, int width)
    {
        if (inputs.Length == 1) return _session.Run(inputs[0], ReadOutput);

        var rows = 3 * Config.Shape.Height;
        var stride = checked(rows * width);
        var length = checked(inputs.Length * stride);
        using var owner = MemoryPool<float>.Shared.Rent(length);
        var pixels = owner.Memory[..length];
        for (var i = 0; i < inputs.Length; i++)
        {
            var actual = inputs[i].Dimensions[3];
            var source = inputs[i].Buffer.Span;
            var destination = pixels.Span.Slice(i * stride, stride);
            if (actual == width)
            {
                source.CopyTo(destination);
                continue;
            }

            // 保持原缩放比例和行顺序，合成 NCHW 后一次运行同一个动态会话。
            for (var row = 0; row < rows; row++)
            {
                var line = destination.Slice(row * width, width);
                source.Slice(row * actual, actual).CopyTo(line);
                line[actual..].Clear();
            }
        }

        var tensor = new DenseTensor<float>(pixels, [inputs.Length, 3, Config.Shape.Height, width]);
        return _session.Run(tensor, ReadOutput);
    }

    /// <summary>Apply the recognizer's alphabet to the score buffer before releasing it.</summary>
    private OcrRecognizerResult[] ReadOutput(ReadOnlySpan<float> scores, ReadOnlySpan<int> shape)
        => Decode(scores, shape, _labels);

    /// <summary>Decode one row of scores per character, retaining the first label in a tie.</summary>
    internal static OcrRecognizerResult[] Decode(ReadOnlySpan<float> scores, ReadOnlySpan<int> shape,
        IReadOnlyList<string> alphabet)
    {
        var results = new OcrRecognizerResult[shape[0]];
        var charCount = shape[1];
        var labelCount = shape[2];
        for (var i = 0; i < results.Length; ++i)
        {
            StringBuilder word = new();
            var lastIndex = 0;
            float score = 0;
            for (var n = 0; n < charCount; ++n)
            {
                // Reduce a contiguous row without allocating a second copy of the model output.
                // Ignore NaNs. A row with no valid score decodes as the blank label.
                var row = scores[..labelCount];
                scores = scores[labelCount..];
                var index = BestLabel(row);
                if (index > 0 && index != lastIndex)
                {
                    score += row[index];
                    word.Append(OcrUtils.GetLabelByIndex(index, alphabet));
                }

                lastIndex = index;
            }

            var text = word.ToString();
            results[i] = new OcrRecognizerResult(text, text.Length > 0 ? score / text.Length : 0);
        }

        return results;
    }

    /// <summary>Use the first occurrence of the highest valid score, or the blank label if none exist.</summary>
    private static int BestLabel(ReadOnlySpan<float> row)
    {
        if (row.IsEmpty) return 0;
        var max = TensorPrimitives.Max(row);
        if (!float.IsNaN(max))
        {
            return max > float.MinValue ? row.IndexOf(max) : 0;
        }

        // A malformed score should only exclude its own label.
        var best = 0;
        max = float.MinValue;
        for (var i = 0; i < row.Length; ++i)
        {
            if (row[i] > max)
            {
                max = row[i];
                best = i;
            }
        }

        return best;
    }

    public string GetConfigName => Config.Name;
}
