using System.Threading;
using BetterGenshinImpact.Core.Script;
using BetterGenshinImpact.GameTask.OneDragon;
using BetterGenshinImpact.Helpers;
using BetterGenshinImpact.Pulonia.Services;
using BetterGenshinImpact.Service.ExternalAccess.Core;
using BetterGenshinImpact.Service.ExternalAccess.Operations;
using BetterGenshinImpact.Service.GameHosting;
using BetterGenshinImpact.Service.I18n;
using BetterGenshinImpact.Service.Interface;
using Microsoft.Extensions.Logging;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Wpf.Ui.Violeta.Controls;

namespace BetterGenshinImpact.Service;

/// <summary>
/// 执行命令行中的任务，规则与对外接口相同：没有指定账号时使用账号列表中的第一个，指定几个就为几个执行。
/// 命令行常由其他程序定时启动，没有人看着，因此有冲突时不询问，只提示并写入日志。
/// </summary>
/// <param name="finder">查找账号</param>
/// <param name="operations">对外操作的入口</param>
/// <param name="scriptGroups">旧调度器的配置组</param>
/// <param name="triggers">任务计划的启动入口</param>
/// <param name="configs">设置，决定是否先更新订阅的脚本</param>
/// <param name="logger">日志</param>
public sealed class CommandLineRunner(ExternalAccountFinder finder, ExternalOperationDispatcher operations, ScriptGroupOperations scriptGroups,
    PuloniaTaskTriggerHost triggers, IConfigService configs, ILogger<CommandLineRunner> logger, Lazy<AccountGameService> games)
{
    /// <summary>
    /// 提前确定目标账号。未指定时不采用可能指向本机的默认账号。
    /// </summary>
    private async Task<string> ResolveDesktopAccountAsync(CommandLineOptions options, CancellationToken ct)
    {
        return options.Accounts.Count switch
        {
            0 => await games.Value.GetOnlyDesktopAccountAsync(ct),
            1 => (await finder.FindAsync(options.Accounts[0], ct)).Id,
            _ => throw new ArgumentException(I18nService.Instance.Translate("一次只能为一个账号启动远程桌面。请使用 --account 指定该账号。"))
        };
    }

    /// <summary>
    /// 返回已接受命令的账号。计划由调度器验证并在轮到它时打开游戏。
    /// </summary>
    internal async Task<string> RunDesktopShortcutAsync(CommandLineOptions options, CancellationToken ct, Func<Task>? showDesktop = null)
    {
        var accountId = await ResolveDesktopAccountAsync(options, ct);
        ct.ThrowIfCancellationRequested();
        if (options.Action == CommandLineAction.PuloniaRun)
        {
            ArgumentException.ThrowIfNullOrWhiteSpace(options.PuloniaPlanId);
            await triggers.SubmitCommandLinePlanAsync(options.PuloniaPlanId, [accountId], requiresDesktop: true, ct);
            return accountId;
        }

        // 只有手动打开快捷方式才显示远程窗口。
        if (showDesktop is not null)
        {
            await showDesktop();
        }
        await games.Value.OpenAutomatedDesktopAsync(accountId, options.HasTaskArgs, ct);
        ct.ThrowIfCancellationRequested();
        await SubmitDesktopCommandAsync(options, accountId, ct);
        return accountId;
    }

    /// <summary>向已打开的远程桌面提交任务，等待进程或调度器确认接收，不在主桌面打开游戏或更新脚本。</summary>
    private Task SubmitDesktopCommandAsync(CommandLineOptions options, string accountId, CancellationToken ct)
    {
        switch (options.Action)
        {
            case CommandLineAction.None or CommandLineAction.Start:
                return Task.CompletedTask;
            case CommandLineAction.StartOneDragon:
                var arguments = new JsonObject();
                SetOneDragonArguments(arguments, options);
                return games.Value.InvokeDesktopAsync(accountId, "soloRuns.start", arguments, ct);
            case CommandLineAction.StartGroups:
                var request = new ScriptGroupRunRequest(options.GroupNames, false) { RequireExactNames = true };
                return games.Value.InvokeDesktopAsync(accountId, BackgroundGameHost.RunScriptGroupsOperation, request, ct);
            default:
                throw new ArgumentException(I18nService.Instance.Translate("无法在远程桌面中执行此命令。"));
        }
    }

    /// <summary>命名方案与普通命令行使用相同的单独任务参数。</summary>
    private static void SetOneDragonArguments(JsonObject arguments, CommandLineOptions options)
    {
        arguments["taskId"] = OneDragonTask.TaskId;
        arguments["parameters"] = options.OneDragonConfigName is { } name ? new JsonObject { [nameof(OneDragonParam.ConfigName)] = name } : null;
    }

    /// <summary>
    /// 执行命令，开始后返回，不等待任务完成。在 UI 线程上调用。
    /// </summary>
    /// <param name="options">命令行</param>
    public async Task RunAsync(CommandLineOptions options)
    {
        IReadOnlyList<ExternalAccount> accounts;
        try
        {
            accounts = options.Accounts.Count == 0 ? [await finder.FindAsync(null)] : await finder.FindAllAsync(options.Accounts);
        }
        catch (Exception exception) when (exception is KeyNotFoundException or ArgumentException)
        {
            Report(exception);
            return;
        }

        // 任务计划自己排队，不需要逐个账号启动
        if (options.PuloniaPlanId is { } planId)
        {
            await triggers.RunFromCommandLineAsync(planId, accounts.Select(account => account.Id).ToArray());
            return;
        }

        // 命令行启动时，并行更新订阅脚本（不阻塞游戏启动和导航）
        // TaskRunner 获取运行环境后会等待这次更新完成，再开始执行任务
        if (configs.Get().ScriptConfig.AutoUpdateBeforeCommandLineRun)
        {
            ScriptRepoUpdater.Instance.StartAutoUpdate();
        }

        // 打开游戏和执行任务都需要很久，不等待完成
        foreach (var account in accounts)
        {
            _ = RunAsync(options, account);
        }
    }

    /// <summary>
    /// 为一个账号执行命令；失败时提示，不影响其他账号。
    /// </summary>
    private async Task RunAsync(CommandLineOptions options, ExternalAccount account)
    {
        var arguments = new JsonObject { [ExternalOperationDispatcher.AccountArgument] = account.Id };
        try
        {
            switch (options.Action)
            {
                case CommandLineAction.StartOneDragon:
                    // 没有写配置名称时，由任务使用账号自己选中的配置
                    SetOneDragonArguments(arguments, options);
                    await operations.InvokeAsync("soloRuns.start", arguments);
                    break;

                case CommandLineAction.StartGroups when options.GroupNames.Length > 0:
                    await scriptGroups.StartAsync(options.GroupNames, account);
                    break;

                case CommandLineAction.Start:
                    await operations.InvokeAsync("runtime.start", arguments);
                    break;
            }
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            Report(exception);
        }
    }

    /// <summary>
    /// 提示命令没有执行的原因。
    /// </summary>
    private void Report(Exception exception)
    {
        logger.LogError("命令行没有执行：{Message}", exception.GetBaseException().Message);
        Toast.Error(exception.GetBaseException().Message);
    }
}
