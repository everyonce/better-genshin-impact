using System.ComponentModel;
using System.Reflection;
using System.Security.Principal;
using System.Runtime.InteropServices;
using System.Runtime.ExceptionServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using BetterGenshinImpact.Service;
using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.Service.ChildSession;
using BetterGenshinImpact.View.Controls.ChildSession;
using BetterGenshinImpact.View.Windows;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

public sealed class ChildSessionCredentialTests
{
    /// <summary>The verified mode requires separately opting into prompt suppression.</summary>
    [Fact]
    public void VerifiedLoginCannotBeUsedForAnInteractiveConnection()
    {
        Assert.False(new ChildSessionConfig().UseVerifiedWindowsSignIn);
        OnStaThread(() =>
        {
            using var host = new RdpActiveXHost { UseVerifiedWindowsSignIn = true };
            const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
            var apply = typeof(RdpActiveXHost).GetMethod("ApplySavedCredentials", flags)!;

            // Both cases must stop before accessing any credential or COM client.
            void CheckRejected()
            {
                var error = Assert.Throws<TargetInvocationException>(() => apply.Invoke(host, [new object()]));
                Assert.IsType<InvalidOperationException>(error.InnerException);
                Assert.StartsWith("Restart in unattended mode", error.InnerException!.Message);
            }

            CheckRejected();
            host.UnattendedWindowsSignIn = true;
            typeof(RdpActiveXHost).GetField("_skipSavedCredentials", flags)!.SetValue(host, true);
            CheckRejected();
        });
    }

    /// <summary>The verified login always uses an account-specific target separate from the original.</summary>
    [Fact]
    public void VerifiedLoginCannotOverwriteTheOriginalTarget()
    {
        using var owner = WindowsIdentity.GetCurrent();
        var target = VerifiedLoginTarget.ForUser(owner);
        Assert.NotEqual(target, ChildSessionCredentials.TargetName);
        Assert.Equal("BetterGI/VerifiedRdp/" + owner.User!.Value, target);
    }


    /// <summary>Older settings keep their saved sign-in behavior. An explicit opt-out is portable.</summary>
    [Fact]
    public void SavedSignInPreferenceSurvivesConfigurationReload()
    {
        Assert.True(Newtonsoft.Json.JsonConvert.DeserializeObject<ChildSessionConfig>("{}")!.UseSavedWindowsSignIn);
        const string settings = """{"useSavedWindowsSignIn":false}""";
        var config = Newtonsoft.Json.JsonConvert.DeserializeObject<ChildSessionConfig>(settings)!;
        Assert.False(config.UseSavedWindowsSignIn);
        var saved = Newtonsoft.Json.JsonConvert.SerializeObject(config);
        Assert.False(Newtonsoft.Json.JsonConvert.DeserializeObject<ChildSessionConfig>(saved)!.UseSavedWindowsSignIn);
    }

    /// <summary>A fresh opted-out client never reaches COM or Credential Manager, even on retry.</summary>
    [Fact]
    public void WindowsSessionSignInLeavesNewClientUntouched()
    {
        OnStaThread(() =>
        {
            using var host = new RdpActiveXHost { UseSavedWindowsSignIn = false };
            var apply = typeof(RdpActiveXHost).GetMethod("ApplySavedCredentials", BindingFlags.Instance | BindingFlags.NonPublic)!;
            apply.Invoke(host, [new object()]);
            apply.Invoke(host, [new object()]);
        });
    }

    /// <summary>A stale child id must not suppress automatic startup after a failed sign-in.</summary>
    [Theory]
    [InlineData(2)]
    [InlineData(1168)]
    [InlineData(7022)]
    public void KnownMissingSessionAllowsFreshStart(int error)
    {
        Assert.Null(ChildSessionNativeMethods.MissingSessionOrThrow(error));
    }

    /// <summary>An access failure or RPC timeout cannot establish that a current game has ended.</summary>
    [Theory]
    [InlineData(5)]
    [InlineData(1722)]
    [InlineData(0)]
    public void AmbiguousSessionErrorsPreventLaunch(int error)
    {
        var failure = Assert.Throws<Win32Exception>(() => ChildSessionNativeMethods.MissingSessionOrThrow(error));
        Assert.Equal(error, failure.NativeErrorCode);
    }

    /// <summary>Check the installed native client's settings without making an RDP connection.</summary>
    [Fact]
    public void UnattendedSignInDoesNotPrompt()
    {
        OnStaThread(() =>
        {
            var type = Type.GetTypeFromCLSID(new Guid(RdpActiveXHost.RdpClientClsid))!;
            var client = Activator.CreateInstance(type)!;
            try
            {
                // Check the opt-in on both the configuration and a real COM object.
                Assert.False(new ChildSessionConfig().UnattendedWindowsSignIn);
                var options = (RdpActiveXHost.IMsRdpClientNonScriptable5)client;
                options.put_AllowPromptingForCredentials(true);
                Assert.True(options.get_AllowPromptingForCredentials());
                using var host = new RdpActiveXHost { UseSavedWindowsSignIn = false };
                host.ConfigureWindowsSignIn(client);
                Assert.True(options.get_AllowPromptingForCredentials());

                host.UnattendedWindowsSignIn = true;
                Assert.Throws<InvalidCastException>(() => host.ConfigureWindowsSignIn(new object()));
                host.ConfigureWindowsSignIn(client);
                Assert.False(options.get_AllowPromptingForCredentials());
                dynamic settings = client;
                Assert.True(string.IsNullOrEmpty((string?)settings.UserName));
                Assert.True(string.IsNullOrEmpty((string?)settings.Domain));
            }
            finally
            {
                Marshal.FinalReleaseComObject(client);
            }
        });
    }

    [Fact]
    public void PasswordIsExcludedFromJsonAndDiagnosticText()
    {
        const string fakeSecret = "test-only-not-a-real-credential";
        var credential = (ChildSessionCredential)Activator.CreateInstance(typeof(ChildSessionCredential),
            BindingFlags.Instance | BindingFlags.NonPublic, null, ["TEST\\user", fakeSecret], null)!;

        Assert.DoesNotContain(fakeSecret, System.Text.Json.JsonSerializer.Serialize(credential));
        Assert.DoesNotContain(fakeSecret, Newtonsoft.Json.JsonConvert.SerializeObject(credential));
        Assert.DoesNotContain(fakeSecret, credential.ToString());
    }

    [Theory]
    [InlineData("", "test")]
    [InlineData("  ", "test")]
    [InlineData("TEST\\user", "")]
    public void IncompleteInputIsRejectedBeforeCredentialManagerAccess(string user, string password)
    {
        Assert.ThrowsAny<ArgumentException>(() => ChildSessionCredentials.Save(user, password));
    }

    /// <summary>
    /// Migrate each installation's existing choice without probing Credential Manager.
    /// A verified login makes the ordinary save and forget controls read-only.
    /// </summary>
    [Theory]
    [InlineData("{}", ChildSessionCredentialStore.TargetName, true)]
    [InlineData("""{"requiresPassword":false}""", ChildSessionCredentialStore.TargetName, true)]
    [InlineData("""{"useSavedWindowsSignIn":false}""", ChildSessionCredentials.TargetName, false)]
    [InlineData("""{"useSavedWindowsSignIn":true}""", ChildSessionCredentials.TargetName, true)]
    [InlineData("""{"useDesktopCloneCredential":false,"useSavedWindowsSignIn":true}""", ChildSessionCredentialStore.TargetName, true)]
    [InlineData("""{"useVerifiedWindowsSignIn":true,"useSavedWindowsSignIn":false}""", null, false)]
    [InlineData("""{"useVerifiedWindowsSignIn":true,"useDesktopCloneCredential":false}""", null, true)]
    public void ExistingInstallationKeepsItsEntry(string desktop, string? expected, bool autoUse)
    {
        var settings = new JsonObject { ["childSessionConfig"] = JsonNode.Parse(desktop) };
        var first = ConfigService.ReadSoftwareSettings(settings).ChildSessionConfig;
        Assert.Equal(expected, ChildSessionCredentials.EditableTarget(first));
        Assert.Equal(autoUse, first.UseSavedWindowsSignIn);

        // A later upgrade must see the same choice, including when a new
        // installation has written useSavedWindowsSignIn for the first time.
        var saved = JsonSerializer.SerializeToNode(first, JsonSerializerOptions.Web);
        var second = ConfigService.ReadSoftwareSettings(
            new JsonObject { ["childSessionConfig"] = saved }).ChildSessionConfig;
        Assert.Equal(first.UseDesktopCloneCredential, second.UseDesktopCloneCredential);
        Assert.Equal(first.UseVerifiedWindowsSignIn, second.UseVerifiedWindowsSignIn);
    }

    /// <summary>Keep native desktop controls on an STA thread and propagate test failures.</summary>
    private static void OnStaThread(Action test)
    {
        Exception? error = null;
        var thread = new Thread(() =>
        {
            try { test(); }
            catch (Exception exception) { error = exception; }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        Assert.True(thread.Join(TimeSpan.FromSeconds(10)));
        if (error is not null) ExceptionDispatchInfo.Capture(error).Throw();
    }
}
