using System.Text;
using BetterGenshinImpact.Pulonia.Models;
using BetterGenshinImpact.Pulonia.Services;
using BetterGenshinImpact.Service;
using System.Linq;
using System.Collections.Generic;
using Microsoft.Extensions.Logging.Abstractions;
using Newtonsoft.Json.Linq;

namespace BetterGenshinImpact.UnitTest.Pulonia;

/// <summary>Pure filesystem compatibility fixtures preserve old state and never invoke a game executor.</summary>
public sealed class PuloniaStateCompatibilityTests : IDisposable
{
    /// <summary>Every test owns a new temporary state directory.</summary>
    private readonly string _root = Path.Combine(Path.GetTempPath(), "bgi-state-compat-" + Guid.NewGuid().ToString("N"));
    /// <summary>The exact primary file under test.</summary>
    private string StatePath => new PuloniaTaskStore(_root).GetStatePath(PuloniaInstanceKey.Primary);

    /// <summary>Build the exact schema-2 top-level grammar, including the old uncertainty collection.</summary>
    private static JObject EmptyLegacy(long sequence = 37) => new()
    {
        // Freeze the fields written by the schema-2 model (git blob 532e2592c71f).
        ["schema_version"] = 2,
        ["sequence"] = sequence,
        ["pending_requests"] = new JArray(),
        ["active_run"] = JValue.CreateNull(),
        ["pending_archives"] = new JArray(),
        ["ledger"] = new JArray(),
        ["uncertain_operations"] = new JArray(),
        ["trigger_states"] = new JArray()
    };

    /// <summary>A future save must tell the player how to preserve their work.</summary>
    [Fact]
    public void FutureSchema_AsksToKeepState()
    {
        var json = JObject.Parse(PuloniaTaskJson.WriteState(new PuloniaTaskState()));
        json["schema_version"] = PuloniaTaskState.CurrentSchemaVersion + 1;

        var error = Assert.Throws<PuloniaTaskStateCompatibilityException>(
            () => PuloniaTaskJson.ReadState(json.ToString()));
        Assert.Contains("Preserve state.json", error.Message);
        Assert.DoesNotContain("delete", error.Message, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("删除", error.Message);
    }

    /// <summary>An entirely empty legacy state keeps its sequence and becomes current without new identities.</summary>
    [Fact]
    public void EmptyLegacyHasLosslessSequenceMapping()
    {
        var state = PuloniaTaskJson.ReadState(EmptyLegacy().ToString());
        Assert.Equal(9, state.SchemaVersion);
        Assert.Equal(37, state.Sequence);
        Assert.Empty(state.PendingRequests);
        Assert.Empty(state.PendingArchives);
        var encoded = JObject.Parse(PuloniaTaskJson.Write(state));
        Assert.Null(encoded.Property("ledger"));
        Assert.Null(encoded.Property("trigger_states"));
        Assert.Null(state.ActiveRun);
    }

    /// <summary>Every identity, uncertainty or cursor-bearing collection requires a real semantic migration.</summary>
    [Theory]
    [InlineData("pending_requests")]
    [InlineData("pending_archives")]
    [InlineData("ledger")]
    [InlineData("uncertain_operations")]
    [InlineData("trigger_states")]
    [InlineData("active_run")]
    public void NonemptyLegacyDoesNotSilentlyDropRecords(string field)
    {
        var json = EmptyLegacy();
        var record = new JObject { ["run_id"] = "c0af6d72-d70f-4e41-8410-91a4025e1b6d" };
        json[field] = field == "active_run" ? record : new JArray(record);
        var error = Assert.Throws<PuloniaTaskStateCompatibilityException>(() => PuloniaTaskJson.ReadState(json.ToString()));
        Assert.Contains("contains jobs or has unknown fields", error.Message);
        Assert.Contains("Preserve state.json", error.Message);
    }

    /// <summary>Missing, null and unknown legacy fields are not proof that old work is absent.</summary>
    [Theory]
    [InlineData("missing")]
    [InlineData("null")]
    [InlineData("unknown")]
    public void IncompleteLegacyCannotConvert(string kind)
    {
        var json = EmptyLegacy();
        if (kind == "missing") json.Remove("uncertain_operations");
        else if (kind == "null") json["uncertain_operations"] = JValue.CreateNull();
        else json["future_operation"] = new JObject();
        Assert.Throws<PuloniaTaskStateCompatibilityException>(() => PuloniaTaskJson.ReadState(json.ToString()));
    }

    /// <summary>A compatibility hold cannot roll back to a newer-looking empty backup or overwrite the original.</summary>
    [Fact]
    public async Task HeldPrimaryDoesNotFallbackOrPermitSave()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(StatePath)!);
        var json = EmptyLegacy();
        json["uncertain_operations"] = new JArray(new JObject { ["operation_id"] = "unresolved" });
        var original = Encoding.UTF8.GetBytes(json.ToString());
        await File.WriteAllBytesAsync(StatePath, original);
        var backup = Encoding.UTF8.GetBytes(PuloniaTaskJson.WriteState(new PuloniaTaskState()));
        await File.WriteAllBytesAsync(StatePath + ".bak", backup);
        using var store = new PuloniaTaskStore(_root);
        await Assert.ThrowsAsync<PuloniaTaskStateCompatibilityException>(() => store.LoadStateAsync(PuloniaInstanceKey.Primary));
        await Assert.ThrowsAsync<PuloniaTaskStateCompatibilityException>(() => store.SaveStateAsync(PuloniaInstanceKey.Primary, new PuloniaTaskState()));
        Assert.Equal(original, await File.ReadAllBytesAsync(StatePath));
        Assert.Equal(backup, await File.ReadAllBytesAsync(StatePath + ".bak"));
    }

    /// <summary>First conversion preserves byte-exact BOM/whitespace and backup bytes across later v4 writes.</summary>
    [Fact]
    public async Task EmptyConversionPreservesBothOriginalFiles()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(StatePath)!);
        var original = new UTF8Encoding(true).GetPreamble().Concat(Encoding.UTF8.GetBytes(EmptyLegacy().ToString() + "\n")).ToArray();
        var backup = Encoding.UTF8.GetBytes(EmptyLegacy(36).ToString() + " ");
        await File.WriteAllBytesAsync(StatePath, original);
        await File.WriteAllBytesAsync(StatePath + ".bak", backup);
        using var store = new PuloniaTaskStore(_root);
        var loaded = await store.LoadStateAsync(PuloniaInstanceKey.Primary);
        Assert.False(File.Exists(StatePath + ".schema-2.original"));
        await store.SaveStateAsync(PuloniaInstanceKey.Primary, loaded.State);
        loaded.State.Sequence++;
        await store.SaveStateAsync(PuloniaInstanceKey.Primary, loaded.State);
        Assert.Equal(original, await File.ReadAllBytesAsync(StatePath + ".schema-2.original"));
        Assert.Equal(backup, await File.ReadAllBytesAsync(StatePath + ".bak.schema-2.original"));
        Assert.Equal(9, JObject.Parse(await File.ReadAllTextAsync(StatePath)).Value<int>("schema_version"));
    }

    /// <summary>Loading only a backup still preserves it before a new primary is published.</summary>
    [Fact]
    public async Task BackupOnlyConversionPreservesItsSource()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(StatePath)!);
        var backup = Encoding.UTF8.GetBytes(EmptyLegacy().ToString());
        await File.WriteAllBytesAsync(StatePath + ".bak", backup);
        using var store = new PuloniaTaskStore(_root);
        var loaded = await store.LoadStateAsync(PuloniaInstanceKey.Primary);
        Assert.True(loaded.RecoveredFromBackup);
        await store.SaveStateAsync(PuloniaInstanceKey.Primary, loaded.State);
        Assert.Equal(backup, await File.ReadAllBytesAsync(StatePath + ".bak.schema-2.original"));
    }

    /// <summary>Concurrent replacement and partial earlier preservation never overwrite original evidence.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ConversionRejectsChangedOrConflictingPreservation(bool archiveCollision)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(StatePath)!);
        var original = Encoding.UTF8.GetBytes(EmptyLegacy().ToString());
        await File.WriteAllBytesAsync(StatePath, original);
        using var store = new PuloniaTaskStore(_root);
        var loaded = await store.LoadStateAsync(PuloniaInstanceKey.Primary);
        var conflictPath = archiveCollision ? StatePath + ".schema-2.original" : StatePath;
        await File.WriteAllTextAsync(conflictPath, "preserved conflicting bytes");
        await Assert.ThrowsAsync<PuloniaTaskStateCompatibilityException>(() => store.SaveStateAsync(PuloniaInstanceKey.Primary, loaded.State));
        Assert.Equal("preserved conflicting bytes", await File.ReadAllTextAsync(conflictPath));
        if (archiveCollision) Assert.Equal(original, await File.ReadAllBytesAsync(StatePath));
    }

    /// <summary>The application-facing service remains queryable while all scheduling and shutdown writes stay blocked.</summary>
    [Fact]
    public async Task ServiceHoldIsDiagnosticAndSurvivesDisposalWithoutWrites()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(StatePath)!);
        var json = EmptyLegacy();
        json["uncertain_operations"] = new JArray(new JObject { ["operation_id"] = "unknown-outcome" });
        var original = Encoding.UTF8.GetBytes(json.ToString());
        await File.WriteAllBytesAsync(StatePath, original);
        var historyPath = Path.Combine(_root, "history", "plan", "legacy-run.json");
        Directory.CreateDirectory(Path.GetDirectoryName(historyPath)!);
        await File.WriteAllTextAsync(historyPath, "immutable historical data");
        using var store = new PuloniaTaskStore(_root);
        await using (var service = new PuloniaTaskService(store, new PuloniaTaskBuilder(store),
            [], new PuloniaGameTaskCoordinator(null!),
            new TaskStopService(NullLogger<TaskStopService>.Instance)))
        {
            Assert.Empty(await service.ListRunsAsync().WaitAsync(TimeSpan.FromSeconds(5)));
            Assert.Contains("compatibility hold", service.RecoveryNotice);
            var error = await Assert.ThrowsAsync<InvalidOperationException>(() => service.EnqueueAsync(new PuloniaTaskRequest { PlanId = "plan" }));
            Assert.IsType<PuloniaTaskStateCompatibilityException>(error.InnerException);
        }
        Assert.Equal(original, await File.ReadAllBytesAsync(StatePath));
        Assert.Equal("immutable historical data", await File.ReadAllTextAsync(historyPath));
        Assert.False(File.Exists(StatePath + ".bak"));
        Assert.False(File.Exists(StatePath + ".schema-2.original"));
    }

    /// <summary>Clean only the test-owned temporary directory; no repository or user state is involved.</summary>
    public void Dispose()
    {
        if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true);
    }

    /// <summary>An empty shared queue contributes its sequence to the primary account only.</summary>
    [Theory]
    [InlineData("state.json")]
    [InlineData("state.json.bak")]
    public async Task EmptySharedQueueSurvivesAnUpgradeAndRollback(string fileName)
    {
        Directory.CreateDirectory(_root);
        const string seed = """{"schema_version":4,"sequence":47,"pending_requests":[],"active_run":null,"pending_archives":[],"ledger":[],"trigger_states":[]}""";
        var source = Path.Combine(_root, fileName);
        await File.WriteAllTextAsync(source, seed, Encoding.UTF8);
        var before = await File.ReadAllBytesAsync(source);

        var account = PuloniaInstanceKey.Primary;
        var other = PuloniaInstanceKey.ForWebView("second-window");
        var store = new PuloniaTaskStore(_root);
        var first = (await store.LoadStateAsync(account)).State;
        Assert.Equal(47, first.Sequence);
        first.Sequence++;
        await store.SaveStateAsync(account, first);
        Assert.Equal(0, (await store.LoadStateAsync(other)).State.Sequence);
        Assert.Equal(before, await File.ReadAllBytesAsync(source));

        // A later run with the old build can raise the sequence, but it cannot
        // roll back the new queue or replace work it doesn't know about.
        Assert.Equal(48, (await store.LoadStateAsync(account)).State.Sequence);
        var newer = JObject.Parse(seed);
        newer["sequence"] = 51;
        await File.WriteAllTextAsync(source, newer.ToString());
        Assert.Equal(51, (await new PuloniaTaskStore(_root).LoadStateAsync(account)).State.Sequence);
    }

    /// <summary>Outstanding shared work prevents both the account queue and the schedule from running.</summary>
    [Theory]
    [InlineData("active_run")]
    [InlineData("pending_requests")]
    [InlineData("pending_archives")]
    [InlineData("ledger")]
    [InlineData("trigger_states")]
    [InlineData("unknown_key")]
    public async Task UpgradeWithOutstandingSharedWork(string field)
    {
        // Check after a downgrade, when new per-instance files are already present.
        var instance = PuloniaInstanceKey.ForWebView("first-window");
        var store = new PuloniaTaskStore(_root);
        await store.SaveStateAsync(instance, new PuloniaTaskState { Sequence = 27 });
        var before = await File.ReadAllBytesAsync(store.GetStatePath(instance));

        var shared = JObject.Parse("""{"schema_version":4,"sequence":4,"pending_requests":[],"active_run":null,"pending_archives":[],"ledger":[],"trigger_states":[]}""");
        var run = new JObject { ["run_id"] = "job-4" };
        shared[field] = field == "active_run" ? run : new JArray(run);
        var path = Path.Combine(_root, "state.json");
        await File.WriteAllTextAsync(path, shared.ToString());
        var legacy = await File.ReadAllBytesAsync(path);
        await Assert.ThrowsAsync<PuloniaTaskStateCompatibilityException>(() => store.LoadRunScheduleAsync());
        await Assert.ThrowsAsync<PuloniaTaskStateCompatibilityException>(() => store.LoadStateAsync(instance));
        await Assert.ThrowsAsync<PuloniaTaskStateCompatibilityException>(
            () => store.SaveStateAsync(instance, new PuloniaTaskState()));

        Assert.Equal(before, await File.ReadAllBytesAsync(store.GetStatePath(instance)));
        Assert.Equal(legacy, await File.ReadAllBytesAsync(path));
        Assert.False(File.Exists(store.RunSchedulePath));
    }

    /// <summary>Interleaved loads and saves must archive the correct primary and backup for each account.</summary>
    [Fact]
    public async Task AnotherAccountCanUpgradeWhileTheFirstIsLocked()
    {
        string[] keys = [PuloniaInstanceKey.Primary, PuloniaInstanceKey.ForWebView("second-window")];
        var store = new PuloniaTaskStore(_root);
        var paths = keys.Select(store.GetStatePath).ToArray();
        var originals = new Dictionary<string, byte[]>();
        var queues = new List<PuloniaTaskState>();
        for (var i = 0; i < keys.Length; ++i)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(paths[i])!);
            foreach (var suffix in new[] { "", ".bak" })
            {
                var file = paths[i] + suffix;
                await File.WriteAllTextAsync(file, EmptyLegacy(20 * i + suffix.Length).ToString(),
                    i == 0 ? new UTF8Encoding(false) : Encoding.UTF8);
                originals[file] = await File.ReadAllBytesAsync(file);
            }
            queues.Add((await store.LoadStateAsync(keys[i])).State);
            Assert.Equal(20 * i, queues[i].Sequence);
        }

        using (File.Open(paths[0], FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            await Assert.ThrowsAsync<IOException>(() => store.SaveStateAsync(keys[0], queues[0]));
            await store.SaveStateAsync(keys[1], queues[1]);
        }

        Assert.Equal(originals[paths[0]], await File.ReadAllBytesAsync(paths[0]));
        await store.SaveStateAsync(keys[0], queues[0]);
        foreach (var (path, bytes) in originals)
            Assert.Equal(bytes, await File.ReadAllBytesAsync(path + ".schema-2.original"));
    }
}
