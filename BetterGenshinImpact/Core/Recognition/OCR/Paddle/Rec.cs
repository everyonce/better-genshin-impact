using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using BetterGenshinImpact.Core.Recognition.OCR.Engine;
using BetterGenshinImpact.Core.Recognition.OCR.Engine.data;
using BetterGenshinImpact.Core.Recognition.ONNX;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;
using OpenCvSharp;
using TensorPrimitives = System.Numerics.Tensors.TensorPrimitives;

namespace BetterGenshinImpact.Core.Recognition.OCR.Paddle;

public class Rec(
    BgiOnnxModel model,
    IReadOnlyList<string> labels,
    OcrVersionConfig config,
    BgiOnnxSessionFactory bgiOnnxFactory)
    : IDisposable
{
    private readonly object _sessionLock = new();
    private readonly InferenceSession _session = bgiOnnxFactory.CreateInferenceSession(model, true);
    /// <summary>CPU threads available to read distinct words in the same frame.</summary>
    private readonly int _wordWorkers = bgiOnnxFactory.WordWorkers(model);

    /// <summary>Open once under the frame lock on the first image with enough text.</summary>
    private InferenceSession? _sharedCpuSession;
    private bool _disposed;

    // _labels = File.ReadAllLines(labelFilePath);

    public void Dispose()
    {
        lock (_sessionLock)
        {
            if (_disposed) return;
            _disposed = true;
            try { _sharedCpuSession?.Dispose(); }
            finally { _session.Dispose(); }
        }
    }

    /// <summary>Read words from one image and return their results in detection order.</summary>
    /// <param name="srcs">Word images from the detector.</param>
    /// <param name="batchSize">Limit simultaneous word reads, or use the selected preset when zero.</param>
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

            var results = new OcrRecognizerResult[srcs.Length];
            var indices = Enumerable.Range(0, srcs.Length);
            var workers = batchSize == 0 ? _wordWorkers : Math.Min(_wordWorkers, batchSize);
            // Health and control crops with up to four words were faster on the regular session.
            if (workers == 1 || srcs.Length <= 4)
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
                var session = _sharedCpuSession ??= bgiOnnxFactory.CreateSharedCpuRecognizer(model);
                Parallel.ForEach(words, options, i => { results[i] = ReadWord(session, srcs[i]); });
            }
            return results;
        }
    }

    /// <summary>Recognize one word, using the same scale and decoder as a complete frame.</summary>
    public OcrRecognizerResult Run(Mat src) => Run([src])[0];

    /// <summary>Preserve this word's aspect ratio. Padding it to match its neighbors changes readings.</summary>
    private int ScaledWidth(Mat src) => (int)Math.Ceiling((double)src.Width / src.Height * config.Shape.Height);

    /// <summary>Keep the normalized input and model output private to this word until it is decoded.</summary>
    private OcrRecognizerResult ReadWord(InferenceSession session, Mat src)
    {
        // Only dispose Mats created in this scope.
        using var converted = src.Channels() switch
        {
            1 => src.CvtColor(ColorConversionCodes.GRAY2BGR),
            3 => null,
            4 => src.CvtColor(ColorConversionCodes.BGRA2BGR),
            var n => throw new ArgumentException($"Expected a grayscale, BGR or BGRA image. Got {n} channels.")
        };
        var shape = new OcrShape(3, ScaledWidth(src), config.Shape.Height);
        var inputTensor = OcrUtils.ResizeNormImg(converted ?? src, shape, out var owner);
        using (owner)
        {
            using IDisposableReadOnlyCollection<DisposableNamedOnnxValue> results = session.Run([
                NamedOnnxValue.CreateFromTensor(session.InputNames[0], inputTensor)
            ]);
            var output = results[0];
            if (output.ElementType is not TensorElementType.Float)
                throw new Exception($"Unexpected output tensor type: {output.ElementType}");

            if (output.ValueType is not OnnxValueType.ONNX_TYPE_TENSOR)
                throw new Exception($"Unexpected output tensor value type: {output.ValueType}");
            var tensor = output.AsTensor<float>();
            // 因为一个已知bug,tensor中内存在dml下使用完后会被释放掉,锁之外的代码会报错
            // DirectML can release this buffer with the result. Decode inside the lock
            // so that only the word and its confidence leave the session.
            ReadOnlySpan<float> scores = tensor is DenseTensor<float> dense && !dense.IsReversedStride
                ? dense.Buffer.Span : tensor.ToArray();
            return Decode(scores, tensor.Dimensions, labels).Single();
        }
    }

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

    public string GetConfigName => config.Name;
}
