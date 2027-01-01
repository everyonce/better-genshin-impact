using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using BetterGenshinImpact.GameTask.Runtime;
using BetterGenshinImpact.Pulonia.Models;
using BetterGenshinImpact.Pulonia.Services;
using BetterGenshinImpact.Service;
using BetterGenshinImpact.ViewModel.Pages.Pulonia;
using BetterGenshinImpact.ViewModel.Windows.Pulonia;
using Microsoft.Extensions.Logging.Abstractions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Xunit;

namespace BetterGenshinImpact.UnitTest.Pulonia;

/// <summary>Synthetic bytes and account/editor metadata only; every credential/switcher operation fails the test.</summary>
public sealed class PuloniaLegacyAccountImageTests : IDisposable
{
    /// <summary>Only this test-owned temporary directory is accessed.</summary>
    private readonly string _root = Path.Combine(Path.GetTempPath(), "pulonia-legacy-image-" + Guid.NewGuid().ToString("N"));
    /// <summary>Ordinary generated legacy account identity, kept exact through every roundtrip.</summary>
    private const string LegacyId = "account_0123456789abcdef0123456789abcdef";
    /// <summary>Known SHA-256 of the synthetic ASCII bytes abc.</summary>
    private const string Pin = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    /// <summary>Real external services must never be reached by these fixtures.</summary>
    private readonly RefusingVault _vault = new();
    /// <summary>Image/login runtime operations must never be reached by editor metadata tests.</summary>
    private readonly RefusingSwitcher _switcher = new();

    /// <summary>Known bytes match without any decoder or filesystem involvement, and caller mutation is detected.</summary>
    [Fact]
    public void PinChecksTheExactGivenBytes()
    {
        var bytes = Encoding.ASCII.GetBytes("abc");
        PuloniaGenshinAccountImageProvenance.Verify(bytes, Pin);
        bytes[0] ^= 1;
        Assert.Throws<InvalidOperationException>(() => PuloniaGenshinAccountImageProvenance.Verify(bytes, Pin));
    }

    /// <summary>A null legacy pin preserves the upstream immutable-path policy without inventing a content claim.</summary>
    [Fact]
    public void NullPinDoesNotInventFingerprint()
    {
        PuloniaGenshinAccountImageProvenance.Verify([1, 2, 3], null);
        PuloniaGenshinAccountImageProvenance.Verify([], null);
        var account = Profile(); account.ImageVersion = null;
        Assert.Equal(JTokenType.Null, JObject.Parse(PuloniaTaskJson.Write(account))["image_version"]!.Type);
    }

    /// <summary>Malformed or uppercase legacy versions cannot weaken the old exact lowercase comparison.</summary>
    [Theory]
    [InlineData("")]
    [InlineData("abc")]
    [InlineData("BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD")]
    [InlineData("ga7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")]
    [InlineData("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n")]
    public void MalformedPinIsRejected(string value)
        => Assert.Throws<InvalidOperationException>(() => PuloniaGenshinAccountImageProvenance.Verify([1], value));

    /// <summary>Both old explicit-null and omitted optional fields remain readable without regenerating account IDs.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void NullAndOmittedLegacyFieldsRoundTrip(bool omitted)
    {
        var doc = JObject.Parse(PuloniaTaskJson.Write(Profile()));
        if (omitted) doc.Remove("image_version"); else doc["image_version"] = JValue.CreateNull();
        var account = PuloniaTaskJson.Read<PuloniaGenshinAccountProfile>(doc.ToString());
        Assert.Equal(LegacyId, account.Id); Assert.Null(account.ImageVersion);
        Assert.Null(PuloniaTaskJson.Read<PuloniaGenshinAccountProfile>(PuloniaTaskJson.Write(account)).ImageVersion);
    }

    /// <summary>The restored field does not relax the shared strict unknown-member or duplicate-key readers.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void OtherUnknownAndDuplicateMembersStayRejected(bool duplicate)
    {
        var json = PuloniaTaskJson.Write(Profile());
        json = duplicate ? json.Insert(json.IndexOf('{') + 1, "\"image_version\":null,")
            : json.Insert(json.IndexOf('{') + 1, "\"image_version_typo\":null,");
        Assert.ThrowsAny<JsonException>(() => PuloniaTaskJson.Read<PuloniaGenshinAccountProfile>(json));
    }

    /// <summary>Serialized account snapshots retain their pin independently of later mutable account edits.</summary>
    [Fact]
    public void SerializedProfileSnapshotRetainsPin()
    {
        var profile = Profile(); var snapshot = PuloniaTaskJson.Write(profile);
        profile.Name = "Changed"; profile.ImagePath = "account-images/new.png"; profile.ImageVersion = null;
        var retained = PuloniaTaskJson.Read<PuloniaGenshinAccountProfile>(snapshot);
        Assert.Equal(LegacyId, retained.Id); Assert.Equal(Pin, retained.ImageVersion);
        Assert.Equal("account-images/legacy.png", retained.ImagePath);
        PuloniaGenshinAccountImageProvenance.Verify(Encoding.ASCII.GetBytes("abc"), retained.ImageVersion);
    }

    /// <summary>Store load/save preserves exact references and the pin while changing ordinary metadata only.</summary>
    [Fact]
    public async Task MetadataRoundtripKeepsIdentityAndPin()
    {
        await SeedAsync(); using var store = Store();
        var settings = await store.LoadAccountSettingsAsync(); var account = settings.Accounts.Single(a => a.Id == LegacyId);
        account.Name = "Edited name"; account.ListText = "masked@example";
        var saved = await store.SaveAccountSettingsAsync(settings);
        var retained = saved.Accounts.Single(a => a.Id == LegacyId);
        Assert.Equal(Pin, retained.ImageVersion); Assert.Equal(account.ImagePath, retained.ImagePath);
        Assert.Equal("100000001", retained.Uid); Assert.Equal(LegacyId, retained.Id);
        Assert.Equal(5, saved.Revision); Assert.Equal(4, settings.Revision);
        Assert.Equal("abc", await File.ReadAllTextAsync(Path.Combine(_root, "account-images", "legacy.png")));
    }

    /// <summary>A rename preserves the saved image. An explicit replacement publishes a new one without touching the vault.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SavingInCurrentEditorPreservesUntouchedProfileData(bool replacePhoto)
    {
        await SeedAsync(hasLogin: true);
        using var store = Store();
        var accounts = new PuloniaAccountService(store, new PuloniaInstanceKeyProvider(PuloniaInstanceKey.Primary));
        var original = (await accounts.LoadAccountsAsync()).Accounts.Single(a => a.Id == LegacyId);
        Assert.Equal(Pin, original.ImageVersion);
        Assert.Equal(PuloniaTaskStore.GetCredentialTarget(LegacyId), original.CredentialReference);

        await using var service = PuloniaAccountsWindowTests.CreateService(store, accounts);
        var editor = PuloniaAccountsWindowTests.CreateViewModel(store, accounts, service);
        try
        {
            await editor.LoadAsync(force: false);
            var item = editor.Accounts.Single(a => a.Id == LegacyId);
            // Capture the legacy file before a replacement, so publication cannot silently overwrite it.
            var originalPath = store.GetAccountImagePath(original.ImagePath!);
            var legacyContent = await File.ReadAllBytesAsync(originalPath);
            byte[] photo = [4, 5, 6];
            item.Name = "Renamed in the current editor";
            if (replacePhoto)
            {
                item.ImagePath = await store.CreateAccountImageAsync(item.Id, photo);
                Assert.NotEqual(original.ImagePath, item.ImagePath);
                original.ImagePath = item.ImagePath;
                original.ImageVersion = null;
            }

            Assert.True(editor.SaveCommand.CanExecute(null));
            await editor.SaveCommand.ExecuteAsync(null);

            var saved = (await store.LoadAccountSettingsAsync()).Accounts.Single(a => a.Id == LegacyId);
            var actual = JObject.FromObject(saved);
            Assert.Equal(item.Name, saved.Name);
            // Only the requested name and optional photo changes are expected in the stored profile.
            original.Name = item.Name;
            Assert.True(JToken.DeepEquals(JObject.FromObject(original), actual));
            Assert.Equal(legacyContent, await File.ReadAllBytesAsync(originalPath));
            if (replacePhoto)
                Assert.Equal(photo, await File.ReadAllBytesAsync(store.GetAccountImagePath(saved.ImagePath!)));
            Assert.Equal(0, _vault.Calls);
        }
        finally
        {
            editor.Close();
        }
    }

    /// <summary>An older editor cannot remove provenance by omitting it, including equivalent Windows path spellings.</summary>
    [Theory]
    [InlineData("account-images/legacy.png")]
    [InlineData("account-images/./legacy.png")]
    [InlineData("ACCOUNT-IMAGES/LEGACY.PNG")]
    public async Task SameImageOmittedPinIsRestored(string path)
    {
        await SeedAsync(); using var store = Store();
        var settings = await store.LoadAccountSettingsAsync(); var account = settings.Accounts.Single(a => a.Id == LegacyId);
        account.ImageVersion = null; account.ImagePath = path; account.Name = "Older editor";
        var saved = await store.SaveAccountSettingsAsync(settings);
        Assert.Null(account.ImageVersion);
        Assert.Equal(Pin, saved.Accounts.Single(a => a.Id == LegacyId).ImageVersion);
        Assert.Equal(Pin, (await store.LoadAccountSettingsAsync()).Accounts.Single(a => a.Id == LegacyId).ImageVersion);
    }

    /// <summary>A metadata save cannot silently repin the same file; the account JSON stays byte-exact on rejection.</summary>
    [Fact]
    public async Task SameImageChangedPinFailsBeforePublication()
    {
        await SeedAsync(); var before = await File.ReadAllBytesAsync(AccountFile);
        using var store = Store(); var settings = await store.LoadAccountSettingsAsync();
        settings.Accounts.Single(a => a.Id == LegacyId).ImageVersion = new string('0', 64);
        await Assert.ThrowsAsync<InvalidOperationException>(() => store.SaveAccountSettingsAsync(settings));
        Assert.Equal(before, await File.ReadAllBytesAsync(AccountFile));
    }

    /// <summary>Removing a pin without a replacement file does not make a broken draft durable.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MissingReplacementCannotDropPin(bool removed)
    {
        await SeedAsync(); var before = await File.ReadAllBytesAsync(AccountFile);
        using var store = Store(); var settings = await store.LoadAccountSettingsAsync();
        var account = settings.Accounts.Single(a => a.Id == LegacyId);
        account.ImageVersion = null; account.ImagePath = removed ? null : "account-images/not-created.png";
        await Assert.ThrowsAsync<InvalidOperationException>(() => store.SaveAccountSettingsAsync(settings));
        Assert.Equal(before, await File.ReadAllBytesAsync(AccountFile));
    }

    /// <summary>A new immutable replacement may follow the null-pin policy while the prior image bytes remain intact.</summary>
    [Fact]
    public async Task SuccessfulReplacementDoesNotOverwriteLegacyImage()
    {
        await SeedAsync(); using var store = Store(); var settings = await store.LoadAccountSettingsAsync();
        var account = settings.Accounts.Single(a => a.Id == LegacyId);
        account.ImagePath = await store.CreateAccountImageAsync(LegacyId, [4, 5, 6]); account.ImageVersion = null;
        var saved = await store.SaveAccountSettingsAsync(settings);
        Assert.Null(saved.Accounts.Single(a => a.Id == LegacyId).ImageVersion);
        Assert.Equal(new byte[] { 4, 5, 6 }, await File.ReadAllBytesAsync(store.GetAccountImagePath(account.ImagePath)));
        Assert.Equal("abc", await File.ReadAllTextAsync(Path.Combine(_root, "account-images", "legacy.png")));
    }

    /// <summary>Catalog admission rejects orphan pins even if the path field is present but blank.</summary>
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData(" ")]
    public void InvalidAccountPinBindingIsRejected(string? path)
    {
        var profile = Profile();
        profile.ImagePath = path;
        var settings = new PuloniaGenshinAccountSettings { Accounts = [profile] };
        Assert.Throws<InvalidOperationException>(() => PuloniaTaskStore.ValidateAccountSettings(settings));
    }

    /// <summary>Editing a second account and returning to the first preserves each account's image policy.</summary>
    [Fact]
    public async Task EditorMetadataAndSelectionKeepPin()
    {
        var other = new PuloniaGenshinAccountProfile { Name = "Second account", Uid = "100000002" };
        await WithEditorAsync(async (store, editor) =>
        {
            var account = editor.Accounts.Single(a => a.Id == LegacyId);
            editor.SelectedAccount = account;
            account.Name = "Editor name";
            account.ListText = "full masked text";
            var second = editor.Accounts.Single(a => a.Id == other.Id);
            editor.SelectedAccount = second;
            second.Name = "Second edit";
            editor.SelectedAccount = account;
            Assert.Equal("Editor name", editor.SelectedAccount?.Name);

            await editor.SaveCommand.ExecuteAsync(null);

            var saved = (await store.LoadAccountSettingsAsync()).Accounts;
            Assert.Equal("Editor name", saved.Single(a => a.Id == LegacyId).Name);
            Assert.Equal(Pin, saved.Single(a => a.Id == LegacyId).ImageVersion);
            Assert.Equal("Second edit", saved.Single(a => a.Id == other.Id).Name);
            Assert.Null(saved.Single(a => a.Id == other.Id).ImageVersion);
        }, other);
    }

    /// <summary>Only a successful save of the new image changes which bytes the account will trust.</summary>
    [Fact]
    public Task EditorCreatedImageTransitionAdoptsNewPolicy() => WithEditorAsync(async (store, editor) =>
    {
        var account = editor.Accounts.Single(a => a.Id == LegacyId);
        var created = await store.CreateAccountImageAsync(LegacyId, [8, 9]);
        account.ImagePath = created;
        // An unsaved path edit leaves the original profile and its content pin intact.
        Assert.Equal(Pin, (await SavedProfileAsync(store)).ImageVersion);

        await editor.SaveCommand.ExecuteAsync(null);

        var saved = await SavedProfileAsync(store);
        Assert.Null(saved.ImageVersion);
        Assert.Equal(created, saved.ImagePath);
        account.Name = "Second metadata edit";
        await editor.SaveCommand.ExecuteAsync(null);
        saved = await SavedProfileAsync(store);
        Assert.Equal("Second metadata edit", saved.Name);
        Assert.Null(saved.ImageVersion);
        Assert.Equal("abc", await File.ReadAllTextAsync(Path.Combine(_root, "account-images", "legacy.png")));
    });

    /// <summary>A failed creation cannot discard the pin during a later metadata save.</summary>
    [Fact]
    public Task FailedCreationLeavesEditorPinUntouched() => WithEditorAsync(async (store, editor) =>
    {
        var canceled = new CancellationToken(canceled: true);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => store.CreateAccountImageAsync(LegacyId, [8], canceled));
        editor.Accounts.Single(a => a.Id == LegacyId).Name = "After failed creation";
        await editor.SaveCommand.ExecuteAsync(null);
        var saved = await SavedProfileAsync(store);
        Assert.Equal("After failed creation", saved.Name);
        Assert.Equal(Pin, saved.ImageVersion);
        Assert.Single(Directory.GetFiles(Path.Combine(_root, "account-images")));
    });

    /// <summary>The catalog path is always inside this test's private temporary root.</summary>
    private string AccountFile => Path.Combine(_root, "accounts.json");
    /// <summary>Construct a store with a fail-fast fake vault; the native credential implementation is never called.</summary>
    private PuloniaTaskStore Store() => new(_root) { CredentialVault = _vault };

    /// <summary>Exercise the actual save command against the temporary store without starting a window, account monitor, or game.</summary>
    private async Task WithEditorAsync(Func<PuloniaTaskStore, PuloniaAccountsViewModel, Task> edit,
        PuloniaGenshinAccountProfile? other = null)
    {
        await SeedAsync(other);
        using var store = Store();
        var accounts = new PuloniaAccountService(store, new PuloniaInstanceKeyProvider(PuloniaInstanceKey.Primary));
        var coordinator = new PuloniaGameTaskCoordinator(null!);
        await using var service = new PuloniaTaskService(store, new PuloniaTaskBuilder(store), [], coordinator,
            new TaskStopService(NullLogger<TaskStopService>.Instance), accountService: accounts);
        var session = new PuloniaPlanEditingSession(store, new PuloniaTaskClipboardService(), service,
            new PuloniaTaskResourceCatalog(), accounts);
        var editor = new PuloniaAccountsViewModel(accounts, store, coordinator, _switcher, session);
        await editor.LoadAsync(force: true);
        await edit(store, editor);
    }

    /// <summary>Read back from disk so an assertion cannot pass on an unsaved draft.</summary>
    private static async Task<PuloniaGenshinAccountProfile> SavedProfileAsync(PuloniaTaskStore store)
        => (await store.LoadAccountSettingsAsync()).Accounts.Single(a => a.Id == LegacyId);

    /// <summary>Create the legacy profile with an exact 40-character identity and synthetic image pin.</summary>
    private static PuloniaGenshinAccountProfile Profile() => new()
    {
        Id = LegacyId, Name = "Synthetic legacy account", Uid = "100000001", LoginMode = PuloniaGenshinAccountLoginMode.Image,
        ImagePath = "account-images/legacy.png", ImageVersion = Pin
    };
    /// <summary>Seed only owned synthetic metadata and three bytes; no image is decoded.</summary>
    private async Task SeedAsync(PuloniaGenshinAccountProfile? other = null, bool hasLogin = false)
    {
        Directory.CreateDirectory(Path.Combine(_root, "account-images"));
        await File.WriteAllBytesAsync(Path.Combine(_root, "account-images", "legacy.png"), Encoding.ASCII.GetBytes("abc"));
        var settings = new PuloniaGenshinAccountSettings { Revision = 4, Accounts = [Profile()] };
        if (hasLogin)
            settings.Accounts.Single().CredentialReference = PuloniaTaskStore.GetCredentialTarget(LegacyId);
        if (other is not null) settings.Accounts.Add(other);
        await File.WriteAllTextAsync(AccountFile, PuloniaTaskJson.Write(settings), new UTF8Encoding(false));
    }

    /// <summary>Even swallowed external-service failures are visible through counters at test cleanup.</summary>
    public void Dispose()
    {
        try { Assert.Equal(0, _vault.Calls); Assert.Equal(0, _switcher.Calls); }
        finally { if (Directory.Exists(_root)) Directory.Delete(_root, true); }
    }

    /// <summary>Credential operations are forbidden, including a normally swallowed failure.</summary>
    private sealed class RefusingVault : IPuloniaCredentialVault
    {
        /// <summary>Count every forbidden invocation.</summary>
        public int Calls { get; private set; }
        /// <inheritdoc />
        public void Write(string target, string userName, string password) { Calls++; throw new InvalidOperationException("Forbidden credential write."); }
        /// <inheritdoc />
        public void Delete(string target) { Calls++; throw new InvalidOperationException("Forbidden credential delete."); }
    }

    /// <summary>Any attempted runtime login/capture is a fixture failure, never a native operation.</summary>
    private sealed class RefusingSwitcher : IPuloniaGenshinAccountSwitcher
    {
        /// <summary>Count every forbidden invocation.</summary>
        public int Calls { get; private set; }
        /// <inheritdoc />
        public Task<string> PrepareAsync(GameRuntime runtime, PuloniaGenshinAccountProfile account, CancellationToken ct)
        { Calls++; throw new InvalidOperationException("Forbidden runtime preparation."); }
        /// <inheritdoc />
        public Task<string?> TryReadUidAsync(GameRuntime runtime, IReadOnlyCollection<string> knownUids, CancellationToken ct)
        { Calls++; throw new InvalidOperationException("Forbidden UID read."); }
        /// <inheritdoc />
        public Task VerifyAsync(GameRuntime runtime, string expectedUid, CancellationToken ct)
        { Calls++; throw new InvalidOperationException("Forbidden runtime verification."); }
        /// <inheritdoc />
        public Task<(string Uid, string ImagePath)> CaptureCurrentAccountAsync(GameRuntime runtime, string accountId, CancellationToken ct)
        { Calls++; throw new InvalidOperationException("Forbidden image capture."); }
    }
}
