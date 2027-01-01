using System.Text.Json;
using BetterGenshinImpact.Core.Script.Group;
using BetterGenshinImpact.Pulonia.Models;
using BetterGenshinImpact.Service.ExternalAccess.Core;
using BetterGenshinImpact.Service.GameHosting;

namespace BetterGenshinImpact.UnitTest.ServiceTests.GameHosting;

/// <summary>
/// 验证工作进程实际使用的任务组解析和游玩位置约束。
/// </summary>
public sealed class DesktopCommandRequestTests
{
    /// <summary>
    /// 普通请求仍可发往旧工作进程。精确匹配是快捷方式显式选择的行为。
    /// </summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void GroupRequestKeepsExactMatchingOptional(bool exact)
    {
        var request = new ScriptGroupRunRequest(["Route"], Loop: false) { RequireExactNames = exact };
        var json = JsonSerializer.SerializeToElement(request, ExternalAccessJson.WriteOptions);
        Assert.Equal(exact, json.TryGetProperty("requireExactNames", out _));
        var restored = json.Deserialize<ScriptGroupRunRequest>(ExternalAccessJson.WriteOptions);
        Assert.Equal(exact, restored!.RequireExactNames);
        Assert.Equal("Route", Assert.Single(restored.Names));
    }

    /// <summary>
    /// 执行顺序由调用方决定，也可以重复同一个组。
    /// </summary>
    [Fact]
    public void GroupSelectionPreservesFirstAndRepeatedRuns()
    {
        var first = new ScriptGroup { Name = "First" };
        var next = new ScriptGroup { Name = "Next" };
        var selected = BackgroundGameHost.SelectExactGroups([first, next], ["Next", "First", "Next"]);
        Assert.Collection(selected, group => Assert.Same(next, group), group => Assert.Same(first, group), group => Assert.Same(next, group));
    }

    /// <summary>
    /// 第一项有效也不能返回部分结果，否则会在后面的名字无效时启动前一项。
    /// </summary>
    [Theory]
    [InlineData("Unknown")]
    [InlineData("first")]
    [InlineData("Ambiguous")]
    public void EntireGroupListMustResolve(string name)
    {
        ScriptGroup[] groups = [new() { Name = "First" }, new() { Name = "Ambiguous" }, new() { Name = "Ambiguous" }];
        var error = Assert.Throws<ExternalAccessException>(() => BackgroundGameHost.SelectExactGroups(groups, ["First", name]));
        Assert.Equal(ExternalErrorCodes.OperationFailed, error.Code);
        Assert.Contains(name, error.Message);
    }

    /// <summary>
    /// 为远程桌面提交的任务不能落到后来选中的本机或云游戏上。普通操作仍可不绑定位置。
    /// </summary>
    [Theory]
    [InlineData(GamePlace.Local)]
    [InlineData(GamePlace.Cloud)]
    [InlineData(null)]
    public void WorkerDispatchRequiresTheRequestedPlace(GamePlace? current)
    {
        Assert.Throws<InvalidOperationException>(() => AccountGameService.RequirePlace(current, GamePlace.Desktop));
        AccountGameService.RequirePlace(GamePlace.Desktop, GamePlace.Desktop);
        AccountGameService.RequirePlace(current, null);
    }
}
