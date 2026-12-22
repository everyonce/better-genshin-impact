using System;
using System.Buffers;
using System.Collections.Generic;
using System.Linq;
using System.Text;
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
    private bool _disposed;

    // _labels = File.ReadAllLines(labelFilePath);

    public void Dispose()
    {
        lock (_sessionLock)
        {
            if (_disposed) return;
            _disposed = true;
            _session.Dispose();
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

        var chooseBatchSize = batchSize != 0 ? batchSize : Math.Min(8, Environment.ProcessorCount);

        return srcs
            .Select((x, i) => (mat: x, i))
            .OrderBy(x => x.mat.Width)
            .Chunk(chooseBatchSize)
            .Select(x => (result: RunMulti(x.Select(x1 => x1.mat).ToArray()), ids: x.Select(x1 => x1.i).ToArray()))
            .SelectMany(x => x.result.Zip(x.ids, (result, i) => (result, i)))
            .OrderBy(x => x.i)
            .Select(x => x.result)
            .ToArray();
    }

    public OcrRecognizerResult Run(Mat src)
    {
        return RunMulti([src]).Single();
    }

    private OcrRecognizerResult[] RunMulti(Mat[] srcs)
    {
        if (srcs.Length == 0) return [];

        for (var i = 0; i < srcs.Length; ++i)
        {
            var src = srcs[i];
            if (src.Empty())
                throw new ArgumentException($"src[{i}] size should not be 0, wrong input picture provided?");
        }

        var modelHeight = config.Shape.Height;
        var maxWidth = (int)Math.Ceiling(srcs.Max(src =>
        {
            var size = src.Size();
            return 1.0 * size.Width / size.Height * modelHeight;
        }));
        List<IMemoryOwner<float>> owners = [];
        try
        {
            return srcs
                // .AsParallel()
                .Select(src =>
                {
                    Mat? channel3 = default;
                    try
                    {
                        channel3 = src.Channels() switch
                        {
                            4 => src.CvtColor(ColorConversionCodes.BGRA2BGR),
                            1 => src.CvtColor(ColorConversionCodes.GRAY2BGR),
                            3 => src,
                            var x => throw new Exception($"Unexpect src channel: {x}, allow: (1/3/4)")
                        };
                        var result = OcrUtils.ResizeNormImg(channel3, new OcrShape(3, maxWidth, modelHeight),
                            out var owner);
                        lock (owners)
                        {
                            owners.Add(owner);
                        }

                        return result;
                    }
                    finally
                    {
                        // Only dispose Mats created in this scope
                        if (channel3 != null && !ReferenceEquals(channel3, src))
                        {
                            channel3.Dispose();
                        }
                    }
                })
                .SelectMany(inputTensor =>
                    {
                        lock (_sessionLock)
                        {
                            ObjectDisposedException.ThrowIf(_disposed, this);
                            // 多线程推理会出现问题，加锁解决。
                            using IDisposableReadOnlyCollection<DisposableNamedOnnxValue> results = _session.Run([
                                NamedOnnxValue.CreateFromTensor(_session.InputNames[0], inputTensor)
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
                            return Decode(scores, tensor.Dimensions, labels);
                        }
                    }
                ).ToArray();
        }
        finally
        {
            owners.ForEach(x => { x.Dispose(); });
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
