using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Windows.Controls;
using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.Service.ChildSession;
using BetterGenshinImpact.View.Controls.ChildSession;
using BetterGenshinImpact.View.Windows;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

public sealed class ChildSessionCredentialTests
{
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

    [Fact]
    public void PasswordEditorStartsEmptyAndClearsOnClose()
    {
        OnStaThread(() =>
        {
            var dialog = new ChildSessionCredentialsWindow();
            var passwordBox = Assert.IsType<PasswordBox>(dialog.FindName("PasswordBox"));
            Assert.Equal("", passwordBox.Password);
            passwordBox.Password = "test-only-not-a-real-credential";
            dialog.Close();
            Assert.Equal("", passwordBox.Password);
        });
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
