using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.Core.Recognition.ONNX;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.ML.OnnxRuntime;

namespace BetterGenshinImpact.UnitTest.CoreTests.RecognitionTests;

public sealed class PaddleOcrCpuOptionsTests
{
    /// <summary>Keep the gameplay preset's existing limit on recognition threads.</summary>
    [Theory]
    [InlineData(1, 1)]
    [InlineData(2, 2)]
    [InlineData(12, 3)]
    [InlineData(24, 4)]
    public void SharesThreadBudgetAcrossWords(int logicalProcessors, int workers)
    {
        var original = new PaddleOcrCpuOptions();
        var parallel = original with { ReadWordsInParallel = true };
        Assert.Equal(1, original.WordWorkers(logicalProcessors));
        Assert.Equal(workers, parallel.WordWorkers(logicalProcessors));
        Assert.NotEqual(original.SignatureSuffix, parallel.SignatureSuffix);
        Assert.Equal(parallel, PaddleOcrCpuConfig.FromOptions(parallel).ToOptions());

        foreach (var mode in new[] { PaddleOcrCpuMode.Custom, PaddleOcrCpuMode.FollowGlobal, PaddleOcrCpuMode.RuntimeAuto })
        {
            var other = parallel with { Mode = mode };
            Assert.Equal(1, other.WordWorkers(logicalProcessors));
            Assert.Equal(other.SignatureSuffix, (other with { ReadWordsInParallel = false }).SignatureSuffix);
        }
    }

    /// <summary>Only recognition moves to the CPU in split mode. Device validation exercises both GPU models.</summary>
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public void HonorsStagePreferences(bool allOnCpu, bool recognitionOnCpu)
    {
        var options = new PaddleOcrCpuOptions { ReadWordsInParallel = true, UseCpuForRecognition = recognitionOnCpu };
        var runtime = ResolvedInferenceRuntime.Cpu(paddleOcrCpu: options) with
        {
            CpuOcr = allOnCpu, Engine = InferenceDeviceType.CUDA
        };
        var factory = new BgiOnnxSessionFactory(NullLogger<BgiOnnxFactory>.Instance, runtime);
        var validation = factory.ForOcrValidation();

        foreach (var model in BgiOnnxModel.GetAll().Where(m => m.Name.StartsWith("PpOcr", StringComparison.Ordinal)))
        {
            var recognition = model.Name.StartsWith("PpOcrRec", StringComparison.Ordinal);
            Assert.Equal(allOnCpu || (recognitionOnCpu && recognition), factory.RunsOcrOnCpu(model));
            Assert.False(validation.RunsOcrOnCpu(model));

            // Validation on CUDA and the detector itself never parallelize this way.
            var cpuRecognition = (allOnCpu || recognitionOnCpu) && recognition;
            Assert.Equal(cpuRecognition ? options.WordWorkers() : 1, factory.WordWorkers(model));
            Assert.Equal(1, validation.WordWorkers(model));
            if (cpuRecognition)
            {
                using var session = new SessionOptions();
                factory.ConfigurePaddleOcrCpu(session, model, true);
                // The regular session still reads small HUD crops at its normal speed.
                Assert.Equal(options.Resolve(false)!.IntraOpThreads, session.IntraOpNumThreads);
            }
        }
    }

    /// <summary>Existing profiles keep their signature until the user enables split mode.</summary>
    [Fact]
    public void PersistsRecognitionDevice()
    {
        var original = new PaddleOcrCpuOptions { Mode = PaddleOcrCpuMode.FollowGlobal };
        Assert.Empty(original.SignatureSuffix);

        var changed = original with { UseCpuForRecognition = true };
        Assert.NotEqual(original.SignatureSuffix, changed.SignatureSuffix);
        Assert.Equal(changed, PaddleOcrCpuConfig.FromOptions(changed).ToOptions());
    }

    [Theory]
    [InlineData(false, ExecutionMode.ORT_SEQUENTIAL, 1)]
    [InlineData(true, ExecutionMode.ORT_PARALLEL, 0)]
    public void CustomOptions_AreAppliedToAllPaddleModels(bool parallel, ExecutionMode mode, int interOp)
    {
        var factory = new BgiOnnxSessionFactory(NullLogger<BgiOnnxFactory>.Instance,
            ResolvedInferenceRuntime.Cpu() with
            {
                PaddleOcrCpu = new()
                {
                    Mode = PaddleOcrCpuMode.Custom,
                    DetectionThreads = 1,
                    RecognitionThreads = 0,
                    InterOpThreads = 0,
                    ParallelExecution = parallel,
                    AllowSpinning = false
                }
            });

        // 所有已注册 PPOCR 版本及语言变体都应使用同一套 CPU 参数。
        foreach (var model in BgiOnnxModel.GetAll()
                     .Where(model => model.Name.StartsWith("PpOcr", StringComparison.Ordinal)))
        {
            using var options = new SessionOptions();
            factory.ConfigurePaddleOcrCpu(options, model, true);
            Assert.Equal(model.Name.StartsWith("PpOcrDet", StringComparison.Ordinal) ? 1 : 0,
                options.IntraOpNumThreads);
            Assert.Equal(interOp, options.InterOpNumThreads);
            Assert.Equal(mode, options.ExecutionMode);
        }
    }
}
