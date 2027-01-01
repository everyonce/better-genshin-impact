using System;
using System.ComponentModel;
using System.Security.Principal;
using System.Threading;
using BetterGenshinImpact.Helpers.Win32;
using Meziantou.Framework.Win32;
using BetterGenshinImpact.Core.Config;

namespace BetterGenshinImpact.Service.ChildSession;

/// <summary>Opt-in credentials for the local Desktop Clone connection only.</summary>
public static class ChildSessionCredentials
{
    public const string TargetName = "BetterGenshinImpact.DesktopClone";
    private static int _revision;
    public static int Revision => Volatile.Read(ref _revision);

    /// <summary>Allow a fresh connection attempt after an explicit save or forget.</summary>
    internal static void Changed() => Interlocked.Increment(ref _revision);

    /// <summary>Read only the selected interactive login. Never fall back to another account.</summary>
    internal static ChildSessionCredential? ReadInteractive(bool useDesktopClone) =>
        useDesktopClone ? Read() : ChildSessionCredentialStore.TryRead();

    /// <summary>Name the vault entry the sign-in controls may edit.</summary>
    internal static string? EditableTarget(ChildSessionConfig config) =>
        config.UseVerifiedWindowsSignIn
            ? null
            : config.UseDesktopCloneCredential ? TargetName : ChildSessionCredentialStore.TargetName;

    /// <summary>Keep the password out of service state.</summary>
    internal static bool IsPresent(ChildSessionConfig config)
    {
        if (config.UseVerifiedWindowsSignIn)
        {
            _ = ReadVerified();
            return true;
        }
        return ReadInteractive(config.UseDesktopCloneCredential) is not null;
    }

    /// <summary>Read the separate credential provisioned for this exact Windows account.</summary>
    internal static ChildSessionCredential ReadVerified()
    {
        using var identity = WindowsIdentity.GetCurrent();
        var saved = CredentialManagerHelper.ReadCredential(VerifiedLoginTarget.ForUser(identity));
        if (saved == null || string.IsNullOrEmpty(saved.Password))
            throw new InvalidOperationException("Open Set up BetterGI RDP login to verify this Windows account.");
        if (!string.Equals(identity.Name, saved.UserName, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("The verified RDP login belongs to a different Windows account.");

        return new ChildSessionCredential(identity.Name, saved.Password);
    }

    /// <summary>Read only when connecting; do not retain the result in configuration or UI state.</summary>
    public static ChildSessionCredential? Read()
    {
        var credential = CredentialManagerHelper.ReadCredential(TargetName);
        return credential == null || string.IsNullOrWhiteSpace(credential.UserName) || string.IsNullOrEmpty(credential.Password)
            ? null
            : new ChildSessionCredential(credential.UserName, credential.Password);
    }

    /// <summary>Call only after the user explicitly chooses to save their Windows sign-in.</summary>
    public static void Save(string userName, string password)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(userName);
        ArgumentException.ThrowIfNullOrEmpty(password);
        CredentialManagerHelper.SaveCredential(TargetName, userName.Trim(), password,
            "Windows sign-in for BetterGI Desktop Clone", CredentialPersistence.LocalMachine);
        Changed();
    }

    public static void Forget()
    {
        try
        {
            // The shared helper swallows errors and logs exception messages. Let the caller
            // display a safe error instead, without potentially sensitive native details.
            CredentialManager.DeleteCredential(TargetName);
        }
        catch (Win32Exception exception) when (exception.NativeErrorCode == 1168)
        {
            // ERROR_NOT_FOUND: forgetting an already missing credential is successful.
        }
        Changed();
    }
}

// Intentionally not a record: generated record ToString() would disclose the password.
/// <summary>
/// 桌面分身的登录凭据。部分电脑（如使用 PIN / Windows Hello 登录、未缓存密码凭据）
/// 无法用当前登录凭据自动完成 RDP 身份验证，每次连接都会弹出密码框；
/// 保存一次后由 BetterGI 在连接时直接提供给 RDP 控件。
/// </summary>
public sealed class ChildSessionCredential
{
    public string UserName { get; }
    [System.Text.Json.Serialization.JsonIgnore]
    [Newtonsoft.Json.JsonIgnore]
    public string Password { get; }

    internal ChildSessionCredential(string userName, string password)
    {
        UserName = userName;
        Password = password;
    }
}
