using System.Runtime.CompilerServices;
using BetterGenshinImpact.Pulonia.Models;
using BetterGenshinImpact.Pulonia.Services;

namespace BetterGenshinImpact.UnitTest.Pulonia;

/// <summary>Only ListRunsAsync is used by activity queries and the results overview. Fail on unexpected calls.</summary>
internal sealed class ReadOnlyTaskLedger : IPuloniaTaskService
{
    /// <summary>本实例内存中的运行，由测试直接填入。</summary>
    public List<PuloniaTaskRunView> Runs { get; } = [];

    /// <inheritdoc />
    public IReadOnlyList<PuloniaTaskDefinition> Definitions { get; } = [];

    /// <inheritdoc />
    public string? RecoveryNotice => null;

    /// <inheritdoc />
    public event EventHandler<PuloniaTaskRunChangedEventArgs>? RunChanged { add { } remove { } }

    /// <inheritdoc />
    public Task<IReadOnlyList<PuloniaTaskRunView>> ListRunsAsync(CancellationToken ct = default)
        => Task.FromResult<IReadOnlyList<PuloniaTaskRunView>>(Runs.ToArray());

    /// <inheritdoc />
    public Task<string> EnqueueAsync(PuloniaTaskRequest request, PuloniaRunContext? context = null, PuloniaTaskPlan? transientPlan = null,
        CancellationToken ct = default) => throw Unexpected();

    /// <inheritdoc />
    public Task<PuloniaTaskRunView> GetRunAsync(string runId, CancellationToken ct = default) => throw Unexpected();

    /// <inheritdoc />
    public Task<PuloniaTaskRunView> WaitForCompletionAsync(string runId, CancellationToken ct = default) => throw Unexpected();

    /// <inheritdoc />
    public Task CancelAsync(string runId, CancellationToken ct = default) => throw Unexpected();

    /// <inheritdoc />
    public Task RequestCancelAsync(string runId, CancellationToken ct = default) => throw Unexpected();

    /// <inheritdoc />
    public Task<PuloniaTaskRunPreview> PreviewAsync(PuloniaTaskRequest request, string? accountId = null, CancellationToken ct = default)
        => throw Unexpected();

    /// <summary>本测试不应调用的操作。</summary>
    /// <param name="member">被调用的成员名</param>
    private static NotSupportedException Unexpected([CallerMemberName] string member = "")
        => new($"跨实例运行视图测试不应调用 {member}。");
}
