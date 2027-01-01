using System.Collections.Generic;
using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using BetterGenshinImpact.Pulonia.Models;
using BetterGenshinImpact.Service.ExternalAccess.Core;
using BetterGenshinImpact.Service.I18n;
using BetterGenshinImpact.Service.Instance;

namespace BetterGenshinImpact.Service.GameHosting;

/// <summary>Connect to the worker for a specific account before requesting anything from its game.</summary>
public sealed partial class AccountGameService
{
    /// <summary>Start determines whether to connect only, or also request the game from the worker.</summary>
    private enum OpenIntent
    {
        /// <summary>Open the configured game, wherever the user normally plays it.</summary>
        Interactive,

        /// <summary>Connect to the control endpoint without making any game request.</summary>
        DesktopEndpoint,

        /// <summary>Connect to the desktop worker and start or attach to its game.</summary>
        DesktopGame
    }

    /// <summary>Use the same account worker and location checks for unattended and interactive starts.</summary>
    internal async Task<string> OpenAutomatedDesktopAsync(string? accountId, bool openGame, CancellationToken ct)
    {
        accountId ??= await GetOnlyDesktopAccountAsync(ct).ConfigureAwait(false);
        ArgumentException.ThrowIfNullOrWhiteSpace(accountId);
        await OpenAsync(accountId, openGame && IsOtherOpen(accountId), showsCloudWindow: false, ct,
            openGame ? OpenIntent.DesktopGame : OpenIntent.DesktopEndpoint).ConfigureAwait(false);
        return accountId;
    }

    /// <summary>
    /// 没指定账号时，只选唯一配置在远程桌面的账号。打开或排队时仍须检查位置。
    /// </summary>
    internal async Task<string> GetOnlyDesktopAccountAsync(CancellationToken ct)
    {
        var profiles = await accounts.LoadAccountsAsync(ct).ConfigureAwait(false);
        var candidates = profiles.Accounts.Where(account => account.Place == GamePlace.Desktop).ToArray();
        return candidates.Length switch
        {
            0 => throw new InvalidOperationException(I18nService.Instance.Translate("请先为一个账号选择“虚拟桌面”作为游玩位置。")),
            1 => candidates[0].Id,
            _ => throw new InvalidOperationException(I18nService.Instance.Translate("有多个账号使用虚拟桌面。请用 --account 指定要启动的账号。"))
        };
    }

    /// <summary>Connect to the reserved worker, rejoining the previous launch if its reply arrived late.</summary>
    private async Task<InstanceEndpoint> ConnectWorkerAsync(RemoteGame game, CancellationToken ct)
    {
        var place = game.Snapshot.Place;
        uint? session = place == GamePlace.Desktop ? await StartDesktopAsync(ct).ConfigureAwait(false) : null;

        async Task LaunchIfNeededAsync()
        {
            if (await GetPlaceAsync(game.AccountId, ct) != place)
            {
                throw new InvalidOperationException("The account’s play location changed during startup.");
            }

            ct.ThrowIfCancellationRequested();
            lock (_gate)
            {
                if (_games.GetValueOrDefault(game.AccountId) != game || game.Snapshot.IsClosing)
                {
                    throw new InvalidOperationException("The account was closed during startup.");
                }
                if (game.Endpoint is not null)
                {
                    return;
                }
                if (game.DispatchedSession is { } dispatched)
                {
                    if (dispatched != session)
                    {
                        throw new InvalidOperationException("A start is still pending on another desktop. Close that worker first.");
                    }
                    return;
                }
            }

            if (session is { } desktop)
            {
                await childSession.LaunchBackgroundProcessAsync(game.AccountId, desktop, ct);
                lock (_gate)
                {
                    // A timed-out caller may not know whether the worker has started. Keep the
                    // reservation until the worker connects or the user closes this account.
                    if (game.Endpoint is null)
                    {
                        game.DispatchedSession = desktop;
                    }
                }
            }
            else
            {
                StartCloudProcess(game.AccountId);
            }
        }

        await ExternalDispatch.OnUiAsync(LaunchIfNeededAsync).ConfigureAwait(false);
        Task connected;
        lock (_gate)
        {
            connected = game.Endpoint is null ? game.WaitConnectedAsync() : Task.CompletedTask;
        }

        try
        {
            await connected.WaitAsync(ConnectTimeout, ct).ConfigureAwait(false);
        }
        catch (TimeoutException exception)
        {
            throw new InvalidOperationException("The BetterGI worker did not connect within a minute.", exception);
        }

        lock (_gate)
        {
            if (_games.GetValueOrDefault(game.AccountId) != game ||
                game.Snapshot is { IsClosing: true } or { IsReconnecting: true } || game.Endpoint is not { } endpoint)
            {
                throw new InvalidOperationException("The worker disconnected during startup.");
            }

            var expected = session is null ? BetterGiInstanceType.WebView : BetterGiInstanceType.ChildSession;
            if (endpoint.AccountId != game.AccountId || endpoint.InstanceType != expected ||
                (session is not null && endpoint.WindowsSessionId != session.Value))
            {
                throw new InvalidOperationException("The connected worker belongs to a different account or desktop.");
            }

            return endpoint;
        }
    }
}
