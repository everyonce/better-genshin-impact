using System;
using System.Collections.Generic;
using System.Linq;
using BetterGenshinImpact.Service.Instance;

namespace BetterGenshinImpact.Helpers;

/// <summary>
/// 命令行参数统一解析，启动时解析一次，各处查询解析结果。
/// </summary>
public class CommandLineOptions
{
    public const string InstanceArgument = "--instance";
    /// <summary>后台进程所属账号的参数，只由主程序启动后台进程时使用。</summary>
    public const string InstanceAccountArgument = "--instance-account";
    public const string RestartFromProcessIdArgument = "--restart-from-pid";
    /// <summary>为哪个账号执行命令的参数，后面是名称、UID 或账号 ID，可以写多次。</summary>
    public const string AccountArgument = "--account";
    /// <summary>安全模式参数：本次启动不加载补丁插件。</summary>
    public const string SafeModeArgument = "--safe-mode";
    public const string OpenDesktopCloneArgument = "--desktopClone";
    /// <summary>Explicit opt-in to local automation lifecycle commands and quiet startup.</summary>
    public const string AutomationArgument = "--automation";

    /// <summary>Bind an upgrade root to one existing clone and game lifetime; normal startup leaves this null.</summary>
    public UpgradeSessionBinding? UpgradeSession { get; private set; }

    private static CommandLineOptions? _instance;

    public static CommandLineOptions Instance => _instance ??= ParseStartup();

    /// <summary>Whether this launch leaves the primary idle for an existing desktop.</summary>
    private bool CanResumeUpgrade { get; init; }

    /// <summary>Only production startup consumes the fixed root binding; the public argument parser stays file/process free.</summary>
    private static CommandLineOptions ParseStartup()
    {
        var options = Parse(Environment.GetCommandLineArgs());
        if (options.InstanceType == BetterGiInstanceType.Primary)
        {
            var bound = UpgradeStartupFile.Consume(AppContext.BaseDirectory,
                options.CanResumeUpgrade,
                options.UpgradeSession is not null, () =>
                {
                    using var process = System.Diagnostics.Process.GetCurrentProcess();
                    return process.SessionId;
                }, DateTimeOffset.UtcNow);
            if (bound is not null) options.UpgradeSession = bound;
        }
        return options;
    }

    public CommandLineAction Action { get; }
    /// <summary>命令行指定运行的已保存计划 ID，不接受路径或任意 JSON。</summary>
    public string? PuloniaPlanId { get; }
    /// <summary>是否应交给 Pulonia 内核，避免旧启动流程触碰游戏。</summary>
    public bool IsPuloniaAction => Action is CommandLineAction.PuloniaRun;

    /// <summary>
    /// 当前 BetterGI 的实例类型。
    /// </summary>
    public BetterGiInstanceType InstanceType { get; }

    /// <summary>
    /// 是否通过命令行明确指定了只能作为客户端运行的实例类型。
    /// </summary>
    public bool HasExplicitInstanceType { get; }

    /// <summary>
    /// 后台进程所属的账号 ID（--instance-account）；主程序为 null。
    /// </summary>
    public string? InstanceAccountId { get; }

    /// <summary>
    /// 应用重启时被替换的旧进程 ID。
    /// </summary>
    public int? RestartFromProcessId { get; }

    /// <summary>
    /// 是否要求安全模式（--safe-mode）：本次启动不加载补丁插件。
    /// </summary>
    public bool SafeMode { get; }
    /// Whether the primary instance should open and connect the desktop clone on startup.
    /// </summary>
    public bool OpenDesktopClone { get; }

    /// <summary>Enable quiet, machine-controlled RDP workflows for this process only.</summary>
    public bool AutomationMode { get; }

    /// <summary>
    /// startOneDragon 时可选的配置名称（第 3 个参数）
    /// </summary>
    public string? OneDragonConfigName { get; }

    /// <summary>
    /// --startGroups 时传入的组名列表（第 3 个参数起）
    /// </summary>
    public string[] GroupNames { get; } = [];

    /// <summary>
    /// 为哪些账号执行命令（--account），按填写的顺序；没有填写时为空，由账号列表中的第一个执行。
    /// </summary>
    public IReadOnlyList<string> Accounts { get; }

    /// <summary>
    /// 是否有命令行任务参数（startOneDragon / --startGroups / start）
    /// </summary>
    public bool HasTaskArgs => Action != CommandLineAction.None;

    /// <summary>
    /// 是否是需要任务自行处理游戏启动的命令
    /// （一条龙、配置组由各自流程中的 TaskRunner 按需启动游戏）
    /// </summary>
    public bool ShouldDeferGameStart => Action is CommandLineAction.StartOneDragon
        or CommandLineAction.StartGroups or CommandLineAction.PuloniaRun;

    private CommandLineOptions(
        CommandLineAction action,
        string? oneDragonConfigName = null,
        string[]? groupNames = null,
        BetterGiInstanceType instanceType = BetterGiInstanceType.Primary,
        bool hasExplicitInstanceType = false,
        int? restartFromProcessId = null,
        string? instanceAccountId = null, string? puloniaPlanId = null,
        bool safeMode = false, IReadOnlyList<string>? accounts = null,
        bool openDesktopClone = false, bool automationMode = false, UpgradeSessionBinding? upgradeSession = null)
    {
        Action = action;
        OneDragonConfigName = oneDragonConfigName;
        GroupNames = groupNames ?? [];
        InstanceType = instanceType;
        HasExplicitInstanceType = hasExplicitInstanceType;
        RestartFromProcessId = restartFromProcessId;
        InstanceAccountId = instanceAccountId;
        PuloniaPlanId = puloniaPlanId;
        SafeMode = safeMode;
        Accounts = accounts ?? [];
        OpenDesktopClone = openDesktopClone;
        AutomationMode = automationMode;
        UpgradeSession = upgradeSession;
    }

    internal static CommandLineOptions Parse(string[] args)
    {
        var launchArgs = args.Skip(1).Select(x => x.Trim()).ToArray();
        // 先识别桌面选项，以免错误的前一个参数把 --automation 当作自己的值。
        var exact = launchArgs.Contains(AutomationArgument, StringComparer.OrdinalIgnoreCase) ||
                    launchArgs.Contains(OpenDesktopCloneArgument, StringComparer.OrdinalIgnoreCase);
        var instanceType = BetterGiInstanceType.Primary;
        var hasExplicitInstanceType = false;
        int? restartFromProcessId = null;
        string? instanceAccountId = null;
        var safeMode = false;
        var accounts = new List<string>();
        var openDesktopClone = false;
        var automationMode = false;
        var commandArgs = new List<string>();
        var upgradeValues = new Dictionary<string, long>(StringComparer.Ordinal);

        for (var index = 0; index < launchArgs.Length; index++)
        {
            var argument = launchArgs[index];
            // The opt-in is all-or-nothing; duplicate, partial and cross-role upgrade arguments fail closed.
            if (argument is "--upgrade-session" or "--upgrade-game-pid" or "--upgrade-game-start")
            {
                if (!TryReadNext(launchArgs, ref index, out var raw)
                    || !long.TryParse(raw, System.Globalization.NumberStyles.None,
                        System.Globalization.CultureInfo.InvariantCulture, out var value)
                    || value <= 0 || !upgradeValues.TryAdd(argument, value))
                    throw new ArgumentException("Invalid or duplicate upgrade lifetime argument.");
                continue;
            }
            if (argument.Equals(AutomationArgument, StringComparison.OrdinalIgnoreCase))
            {
                automationMode = true;
                continue;
            }
            if (argument.Equals(OpenDesktopCloneArgument, StringComparison.OrdinalIgnoreCase))
            {
                openDesktopClone = true;
                continue;
            }

            if (argument.Equals(InstanceArgument, StringComparison.OrdinalIgnoreCase))
            {
                if (exact && hasExplicitInstanceType)
                {
                    throw new ArgumentException("Supply --instance only once.");
                }
                if (TryReadNext(launchArgs, ref index, out var instanceTypeValue))
                {
                    var parsedType = instanceTypeValue.ToLowerInvariant() switch
                    {
                        "childsession" => BetterGiInstanceType.ChildSession,
                        "webview" => BetterGiInstanceType.WebView,
                        _ => (BetterGiInstanceType?)null
                    };
                    if (parsedType is not null)
                    {
                        instanceType = parsedType.Value;
                        hasExplicitInstanceType = true;
                    }
                }
                if (exact && !hasExplicitInstanceType)
                {
                    throw new ArgumentException("For an automated RDP worker, use --instance childsession. To start the host, omit --instance.");
                }
                continue;
            }

            if (argument.Equals(InstanceAccountArgument, StringComparison.OrdinalIgnoreCase))
            {
                var hasId = TryReadNext(launchArgs, ref index, out var accountIdValue);
                if (exact && (!hasId || instanceAccountId is not null || accountIdValue.Length == 0 ||
                              accountIdValue.StartsWith("--", StringComparison.Ordinal)))
                {
                    throw new ArgumentException("Supply --instance-account once with the worker’s account ID.");
                }
                if (hasId)
                {
                    instanceAccountId = accountIdValue;
                }
                continue;
            }

            if (argument.Equals(RestartFromProcessIdArgument, StringComparison.OrdinalIgnoreCase))
            {
                if (TryReadNext(launchArgs, ref index, out var processIdValue)
                    && int.TryParse(processIdValue, out var parsedProcessId)
                    && parsedProcessId > 0)
                {
                    if (exact && restartFromProcessId is not null)
                    {
                        throw new ArgumentException("Supply --restart-from-pid only once.");
                    }
                    restartFromProcessId = parsedProcessId;
                }
                else if (exact)
                {
                    throw new ArgumentException("After --restart-from-pid, supply a valid process ID.");
                }
                continue;
            }

            if (argument.Equals(AccountArgument, StringComparison.OrdinalIgnoreCase))
            {
                // A missing account must never turn "--automation" into a name
                // and silently make this an ordinary, visible launch.
                if (!TryReadNext(launchArgs, ref index, out var account) ||
                    string.IsNullOrEmpty(account) || account.StartsWith("--", StringComparison.Ordinal))
                {
                    throw new ArgumentException("After --account, supply an account name, UID or profile ID.");
                }

                accounts.Add(account);
                continue;
            }

            if (argument.Equals(SafeModeArgument, StringComparison.OrdinalIgnoreCase))
            {
                safeMode = true;
                continue;
            }

            commandArgs.Add(argument);
        }

        if (commandArgs.Count == 0)
        {
            return Create(CommandLineAction.None);
        }

        var arg1 = commandArgs[0];
        var extra = commandArgs.Skip(1).ToArray();

        // Old desktop shortcuts sometimes include the verb in a longer string.
        // In a background launch require an exact verb before starting a game.
        bool IsVerb(string verb) => exact
            ? arg1.Equals(verb, StringComparison.OrdinalIgnoreCase)
              || arg1.Equals("--" + verb, StringComparison.OrdinalIgnoreCase)
              || arg1.Equals("-" + verb, StringComparison.OrdinalIgnoreCase)
            : arg1.Contains(verb, StringComparison.OrdinalIgnoreCase);
        if (arg1.Equals("--pulonia-run", StringComparison.OrdinalIgnoreCase))
        {
            if (extra.Length != 1)
                throw new ArgumentException("--pulonia-run 需要且只接受一个计划 ID。");
            Pulonia.Services.PuloniaTaskValidator.ValidateId(extra[0], "--pulonia-run");
            return Create(CommandLineAction.PuloniaRun, puloniaPlanId: extra[0]);
        }

        if (IsVerb("startOneDragon"))
        {
            if (exact && extra.Length > 1)
            {
                throw new ArgumentException("Put the configuration name in quotes if it contains spaces. startOneDragon accepts one name.");
            }
            return Create(
                CommandLineAction.StartOneDragon,
                oneDragonConfigName: extra.Length > 0 ? extra[0] : null);
        }

        if (arg1.Equals("--startGroups", StringComparison.OrdinalIgnoreCase))
        {
            if (exact && (extra.Length == 0 || extra.Any(string.IsNullOrWhiteSpace)))
            {
                throw new ArgumentException("After --startGroups, list the script groups to run.");
            }
            return Create(
                CommandLineAction.StartGroups,
                groupNames: extra);
        }

        if (IsVerb("start"))
        {
            if (exact && extra.Length != 0)
            {
                throw new ArgumentException("Use start on its own. To choose an account, use --account followed by its name, UID or profile ID.");
            }
            return Create(CommandLineAction.Start);
        }

        if (automationMode || openDesktopClone)
        {
            throw new ArgumentException("Unknown desktop command. Use start, startOneDragon, --startGroups or --pulonia-run, or omit the command to connect without starting the game.");
        }

        return Create(CommandLineAction.None);

        CommandLineOptions Create(
            CommandLineAction action,
            string? oneDragonConfigName = null,
            string[]? groupNames = null, string? puloniaPlanId = null)
        {
            // Both direct arguments and the fixed launcher's startup file
            // must select an idle primary with no account or task overrides.
            if (exact)
            {
                // 远程工作进程启动后不能通过主机窗口接收命令，不得接受会被忽略的任务。
                if (hasExplicitInstanceType)
                {
                    if (instanceType != BetterGiInstanceType.ChildSession || openDesktopClone ||
                        instanceAccountId is null || accounts.Count != 0)
                    {
                        throw new ArgumentException("To start an RDP worker, use --instance childsession --instance-account ID --automation.");
                    }
                    if (action is not (CommandLineAction.Start or CommandLineAction.None))
                    {
                        throw new ArgumentException("Submit tasks to the BetterGI host. A worker accepts start to open Genshin or no command to wait.");
                    }
                }
                else if (instanceAccountId is not null)
                {
                    throw new ArgumentException("Use --account to choose the host’s target. --instance-account is only for workers.");
                }
                else if (accounts.Count > 1)
                {
                    throw new ArgumentException("Use --account once to choose the account that should play in Virtual Desktop.");
                }
            }

            var canResumeUpgrade = automationMode && openDesktopClone && !safeMode &&
                                   instanceType == BetterGiInstanceType.Primary && !hasExplicitInstanceType &&
                                   restartFromProcessId is null && instanceAccountId is null && accounts.Count == 0 &&
                                   action == CommandLineAction.None && commandArgs.Count == 0;
            UpgradeSessionBinding? upgrade = null;
            if (upgradeValues.Count != 0)
            {
                if (upgradeValues.Count != 3 || !canResumeUpgrade)
                    throw new ArgumentException("Upgrade startup requires an automated, task-free primary and all lifetime fields.");
                upgrade = new UpgradeSessionBinding(checked((int)upgradeValues["--upgrade-session"]),
                    checked((int)upgradeValues["--upgrade-game-pid"]), upgradeValues["--upgrade-game-start"]);
            }
            return new CommandLineOptions(
                action,
                oneDragonConfigName,
                groupNames,
                instanceType,
                hasExplicitInstanceType,
                restartFromProcessId,
                instanceAccountId, puloniaPlanId, safeMode, accounts,
                openDesktopClone, automationMode, upgrade)
            {
                CanResumeUpgrade = canResumeUpgrade
            };
        }
    }

    private static bool TryReadNext(string[] args, ref int index, out string value)
    {
        if (index + 1 >= args.Length)
        {
            value = string.Empty;
            return false;
        }

        value = args[++index];
        return true;
    }
}

public enum CommandLineAction
{
    /// <summary>双击启动，无命令行参数</summary>
    None,

    /// <summary>纯 "start" — 仅启动截图器</summary>
    Start,

    /// <summary>startOneDragon — 启动一条龙</summary>
    StartOneDragon,

    /// <summary>--startGroups — 启动调度组</summary>
    StartGroups,
    /// <summary>通过计划 ID 手动提交新运行。</summary>
    PuloniaRun,

}
