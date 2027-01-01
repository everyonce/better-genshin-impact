using System.Text.Json;
using BetterGenshinImpact.Service.ExternalControl;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Compatibility and rejection tests for the optional post-release acknowledgement.</summary>
public sealed class PilotSettlementTests
{
    /// <summary>The status extension is absent by default, including on older scripts.</summary>
    [Fact]
    public void OldHeartbeatRemainsCompatible()
    {
        var heartbeat = JsonSerializer.Deserialize<PilotHeartbeat>("""{"state":"idle","frameId":766}""")!;
        Assert.Null(heartbeat.GetSettledRequestId(true));
        var json = JsonSerializer.Serialize(new ExternalControlStatus { SettledRequestId = null });
        Assert.DoesNotContain("settledRequestId", json);
    }

    /// <summary>An exact idle acknowledgement survives both wire schemas.</summary>
    [Fact]
    public void AcknowledgementSurvivesServiceSerialization()
    {
        var data = """{"state":"idle","frameId":766,"settledRequestId":"move_755-a"}""";
        var heartbeat = JsonSerializer.Deserialize<PilotHeartbeat>(data)!;
        var id = heartbeat.GetSettledRequestId(true);
        var status = JsonSerializer.SerializeToElement(new ExternalControlStatus { SettledRequestId = id });
        Assert.Equal("move_755-a", status.GetProperty("settledRequestId").GetString());
        Assert.Null(heartbeat.GetSettledRequestId(false));

        foreach (var bad in new[]
        {
            heartbeat with { Error = "Could not release" },
            heartbeat with { State = "stopped" },
            heartbeat with { State = "running" },
            heartbeat with { ActiveRequestId = id },
            heartbeat with { FrameId = 0 },
            heartbeat with { SettledRequestId = new string('A', 81) },
            heartbeat with { SettledRequestId = "move\n" }
        })
        {
            Assert.Null(bad.GetSettledRequestId(true));
        }
    }
}
