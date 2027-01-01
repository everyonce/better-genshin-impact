using System.IO;
using BetterGenshinImpact.Core.Recognition;
using BetterGenshinImpact.GameTask.Model.Area;
using Microsoft.ClearScript;
using Microsoft.ClearScript.V8;
using OpenCvSharp;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>
/// Exercises BetterGI’s native matcher on the recorded tracker crops.
/// The first two show a teleporter misread as “C”. The third is real
/// quest text. The next four show the Guild emblem misread
/// as “4”, “a” and twice as “Q”. The final three show the gate at idle,
/// just after a reset, and with metal trim in view beforehand.
/// </summary>
public sealed class TrackerLandmarkTests : IDisposable
{
    /// <summary>Native-scale crops from the two stops, followed by a real quest label.</summary>
    private readonly Mat _views;
    /// <summary>Use BetterGI's own JS, vision bindings and matcher.</summary>
    private readonly V8ScriptEngine _engine = new(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding);

    /// <summary>Order of the original crops in the embedded photograph strip.</summary>
    private enum View
    {
        /// <summary>First patrol at the teleporter.</summary>
        GateOne,
        /// <summary>Second patrol at the teleporter.</summary>
        GateTwo,
        /// <summary>Quest title and distance in the tracker.</summary>
        Quest,
        /// <summary>Guild emblem misread as a digit.</summary>
        Digit,
        /// <summary>Guild emblem misread as a letter.</summary>
        Letter,
        /// <summary>First Q as the character arrived on the street.</summary>
        GuildApproach,
        /// <summary>Second Q, seen while checking the street before a camera turn.</summary>
        RefusedCameraTurn,
        /// <summary>Stationary gate view that read as U on the ninth walk.</summary>
        IdleGate,
        /// <summary>The journal button misread as “Ei” after the sixth patrol.</summary>
        AfterGateReset,
        /// <summary>Gate with the sunlit teleporter visible below the button.</summary>
        BeforeReset
    }

    /// <summary>Load the shipped script and template, without a game window.</summary>
    public TrackerLandmarkTests()
    {
        using var stream = GetType().Assembly.GetManifestResourceStream("TrackerLandmarkViews.png");
        _views = Mat.FromStream(stream!, ImreadModes.Color);
        var pilot = Path.Combine(AppContext.BaseDirectory, "User/JsScript/ActOnePilot");
        foreach (var asset in new[] { "gate-teleporter-ring.png", "guild-emblem.png", "guild-emblem-entrance.png", "journal-icon.png" })
        {
            Assert.True(File.Exists(Path.Combine(pilot, "assets", asset)), $"Missing task image {asset}.");
        }
        _engine.AddHostObject("OpenCvSharp", new HostTypeCollection(typeof(Mat).Assembly));
        _engine.AddHostType("RecognitionObject", typeof(RecognitionObject));
        _engine.AddHostObject("readAsset", new Func<string, Mat>(name => Cv2.ImRead(Path.Combine(pilot, name))));
        _engine.Execute("var file = { readImageMatSync: name => readAsset(name) };");
        _engine.Execute(File.ReadAllText(Path.Combine(pilot, "mission.js")));
        _engine.Execute(File.ReadAllText(Path.Combine(pilot, "bgi.js")));
    }

    /// <summary>Release the native script engine and image buffer.</summary>
    public void Dispose()
    {
        _engine.Dispose();
        _views.Dispose();
    }

    /// <summary>Restore a recorded crop to its original coordinates.</summary>
    private Mat Screen(View row)
    {
        var image = new Mat(1080, 1920, MatType.CV_8UC3, Scalar.Black);
        // The earlier captures start at (50, 190). The last three include the journal.
        const int firstTall = (int)View.IdleGate;
        int index = (int)row;
        var bounds = index >= firstTall ? new Rect(40, 175, 655, 180) : new Rect(50, 190, 645, 165);
        int top = Math.Min(index, firstTall) * 165 + Math.Max(0, index - firstTall) * 180;
        using var crop = _views.SubMat(new Rect(0, top, bounds.Width, bounds.Height));
        using var region = image.SubMat(bounds);
        crop.CopyTo(region);
        return image;
    }

    /// <summary>Test the published HUD, including the original OCR box and native frame stamp.</summary>
    private bool Removed(Mat screen, string mutation = "", bool atGuild = false)
        => Recognized(screen, mutation, atGuild, margin: false);

    /// <summary>Use the full-screen OCR box that touched six rows of the empty tracker.</summary>
    private bool JournalAtGate(Mat screen, string mutation = "")
        => Recognized(screen, mutation, atGuild: false, margin: true);

    /// <summary>Require evidence for the specific landmark under test.</summary>
    private bool Recognized(Mat screen, string mutation, bool atGuild, bool margin)
    {
        _engine.Script.atMargin = margin;
        using var image = new ImageRegion(screen.Clone(), 0, 0);
        _engine.AddHostObject("image", image);
        return (bool)_engine.Evaluate("""
            (() => {
                const pos = {map:'Teyvat', x:-1119.26, y:2191.03, cameraAngle:355};
                const request = {mission:'observe'};
                const hud = {world:true, groundControls:true, healthPct:1, enemyBarObservation:{state:'clear'},
                    captureStamp:{session:'gate', frameId:3, capturedAt:342}, objectives:['C']};
                const rows = [{text:'C', x:65, y:230, width:143, height:85}];
                const full = [{text:'Kaeya', x:1720, y:480, width:80, height:18}];

            """ + "\nconst guild = " + (atGuild ? "true" : "false") + ";\n" + """
                if (atMargin) {
                    Object.assign(pos, {x:-1119.27, y:2191.17, cameraAngle:8});
                    hud.objectiveChanged = false;
                    hud.objectives = [];
                    rows.length = 0;
                    full.push({text:'Ei', x:28, y:163, width:63, height:73});
                }
                if (guild) {
                    Object.assign(pos, {x:-938.28, y:2226.87, cameraAngle:225});
                    Object.assign(rows[0], {text:'4', x:217, y:247, width:29, height:33});
                    hud.objectives = ['4'];
                }
            """ + "\n" + mutation + ";\n" + """
                const before = JSON.stringify(hud.objectives);
                checkTrackerLandmarks(image, request, hud, pos, rows, full, v => v?.dispose?.());
                if (atMargin) {
                    const page = hud.trackerMarginButton;
                    if (!page) return false;
                    if (page.row !== full[1] || !(page.score >= .96) || page.session !== 'gate' ||
                        page.frameId !== 3 || page.capturedAt !== 342 || hud.groundObjectiveIgnored ||
                        before !== JSON.stringify(hud.objectives))
                        throw Error("Missing native evidence at the tracker margin");
                    return true;
                }
                if (hud.objectives.length) return false;
                const match = guild ? hud.guildTrackerEmblem : hud.gateTrackerCrystal;
                if (match?.frameId !== 3 || match.capturedAt !== 342 || !(match.score >= (guild ? .95 : .86)) ||
                    hud.groundObjectiveIgnored !== rows) throw Error("Missing evidence for this image");
                return true;
            })()
            """);
    }

    /// <summary>The same emblem produced two different native OCR results on successive patrols.</summary>
    [Fact]
    public void GuildEmblemIsRecognizedWithBothReadings()
    {
        using var digit = Screen(View.Digit);
        Assert.True(Removed(digit, atGuild: true));

        using var letter = Screen(View.Letter);
        Assert.True(Removed(letter, """
            Object.assign(rows[0], {text:'a', x:216, width:30, height:34});
            hud.objectives = ['a'];
            """, atGuild: true));
    }

    /// <summary>OCR output and pose from frame 902, when the second stationary view prevented a camera turn.</summary>
    private const string NightApproach = """
        Object.assign(pos, {x:-938.34, y:2226.91, cameraAngle:219.5});
        Object.assign(rows[0], {text:'Q', x:337, y:245, width:49, height:54});
        full.push({text:'B', x:32, y:171, width:57, height:60});
        hud.objectives = ['Q'];
        """;

    /// <summary>Match two misread views using a reference from a third frame where the tracker read blank.</summary>
    [Fact]
    public void GuildApproachAtNight()
    {
        using var first = Screen(View.GuildApproach);
        using var refused = Screen(View.RefusedCameraTurn);
        Assert.True(Removed(first, NightApproach + "Object.assign(rows[0], {x:338, width:47, height:52})", atGuild: true));
        Assert.True(Removed(refused, NightApproach, atGuild: true));
    }

    /// <summary>A second tracker label, different pose or unsafe field must still prevent removal.</summary>
    [Theory]
    [InlineData("full.push(full[1])")]
    [InlineData("full[1].height++")]
    [InlineData("rows[0].x -= 5")]
    [InlineData("pos.cameraAngle++")]
    [InlineData("pos.x += 2")]
    [InlineData("hud.objectives[0] = rows[0].text = 'R'")]
    [InlineData("hud.hostileDirectionArrow = {}")]
    public void KeepUncertainNightReadings(string change)
    {
        using var refused = Screen(View.RefusedCameraTurn);
        Assert.False(Removed(refused, NightApproach + change, atGuild: true));
    }

    /// <summary>Even a single bright pixel outside the emblem's silhouette could be quest text.</summary>
    [Theory]
    [InlineData(0)]
    [InlineData(255)]
    public void KeepQuestDistanceAndTitleOnNightApproach(byte blue)
    {
        using var refused = Screen(View.RefusedCameraTurn);
        refused.Set(260, 620, new Vec3b(blue, 255, 255));
        Assert.False(Removed(refused, NightApproach, atGuild: true));
    }

    /// <summary>Do not ignore a quest, hazard, missing scan or change of position.</summary>
    [Theory]
    [InlineData("pos.x += 2")]
    [InlineData("pos.cameraAngle += 3")]
    [InlineData("hud.interact = true")]
    [InlineData("hud.enemyBarObservation = null")]
    [InlineData("hud.hostileDirectionArrow = {}")]
    [InlineData("full.length = 0")]
    [InlineData("full.push({text:'Speak to Katheryne', x:230, y:250, width:160, height:24})")]
    [InlineData("rows.push(rows[0])")]
    [InlineData("rows[0].text = '4/4'")]
    [InlineData("rows[0].x = NaN")]
    [InlineData("rows[0].width = 70")]
    [InlineData("rows[0].y += 8")]
    [InlineData("hud.objectives = ['a']")]
    [InlineData("hud.objectives = ['4','Speak to Katheryne']")]
    public void KeepUncertainGuildReadings(string change)
    {
        using var view = Screen(View.Digit);
        Assert.False(Removed(view, change, atGuild: true));
    }

    /// <summary>A bright mark inside the icon box but off its curved shape may be text.</summary>
    [Fact]
    public void AWhitePixelOffTheEmblemVetoesRemoval()
    {
        using var photo = Screen(View.Digit);
        photo.At<Vec3b>(271, 217) = new Vec3b(255, 255, 255);
        Assert.False(Removed(photo, atGuild: true));
    }

    /// <summary>Treat the crystal as scenery only in the measured scene and field state.</summary>
    [Fact]
    public void OriginalRingIsRecognizedInBothPatrols()
    {
        foreach (var row in new[] { View.GateOne, View.GateTwo })
        {
            using var scene = Screen(row);
            Assert.True(Removed(scene), $"Crop {row}");
        }

        using var screen = Screen(View.GateOne);
        foreach (var change in new[]
        {
            "pos.x += 2", "pos.cameraAngle = 350", "rows[0].width = 22", "rows[0].text = 'D'",
            "rows.push({text:'Go'})", "full[0].x = 70; full[0].y = 240", "full[0].height = NaN",
            "hud.interact = true", "hud.healthPct = .8", "hud.hostileDirectionArrow = true",
            "hud.enemyBarObservation.state = 'ambiguous'", "hud.world = false", "hud.climbing = true",
            "request.mission = 'combat'", "full.length = 0"
        }) Assert.False(Removed(screen, change), change);

        screen.SetTo(Scalar.Black);
        Assert.False(Removed(screen));
    }

    /// <summary>The crop read the metal trim as “7” while the full pass read the button as “B”.</summary>
    [Fact]
    public void KeepTheTrackerFragmentBelowTheMatchedButton()
    {
        using var scene = Screen(View.BeforeReset);
        const string both = """
            Object.assign(pos, {x:-1119.87, y:2190.89, cameraAngle:3});
            Object.assign(request, {mission:'questStep', step:'explorationWaypointRelook',
                objective:'Explore for Adventure Rank'});
            full[1] = {text:'B', x:24, y:160, width:72, height:75};
            hud.objectives = ['7'];
            rows.push({text:'7', x:63, y:262, width:81, height:56});
            """;

        Assert.True(JournalAtGate(scene, both));
        Assert.False(JournalAtGate(scene, both + "rows[0].y = 234"));
        Assert.False(JournalAtGate(scene, both + "hud.objectives[0] = rows[0].text = 'Walk'"));
        Assert.False(JournalAtGate(scene, both + "full[2] = rows[0]"));
        Cv2.Rectangle(scene, new Rect(65, 234, 1, 1), Scalar.White, -1);
        Assert.False(JournalAtGate(scene, both));
    }

    /// <summary>The button stays white against dark stone. Its OCR box extends into a shaded, empty tracker.</summary>
    [Fact]
    public void GateCameraResetCanRecognizeTheJournalAboveAnEmptyTracker()
    {
        using var scene = Screen(View.AfterGateReset);
        Assert.True(JournalAtGate(scene));
        Assert.True(JournalAtGate(scene, "full[1].text = '8'"));
        Assert.False(JournalAtGate(scene, "full[1].y += 10"));
        Assert.False(JournalAtGate(scene, "full[1].text = 'Go to Mondstadt'"));
        Assert.False(JournalAtGate(scene, "full[2] = full[1]"));
        Assert.False(JournalAtGate(scene, "rows.push({text:'Go'})"));
        Assert.False(JournalAtGate(scene, "hud.objectiveChanged = true"));
        Assert.False(JournalAtGate(scene, "hud.enemyBarObservation.state = 'ambiguous'"));
        Assert.False(JournalAtGate(scene, "pos.x += 5"));

        // A single pixel in the overlapping strip could be part of a title or distance.
        foreach (var ink in new[] { Scalar.White, new Scalar(70, 180, 250) })
        {
            using var labeled = scene.Clone();
            Cv2.Rectangle(labeled, new Rect(85, 234, 1, 1), ink, -1);
            Assert.False(JournalAtGate(labeled));
        }

        Cv2.Rectangle(scene, new Rect(38, 182, 40, 45), Scalar.White, -1);
        Assert.False(JournalAtGate(scene));
    }

    /// <summary>
    /// The idle waypoint animation in this gate recording alternated between C and U.
    /// A one-pixel clip at the left edge of the tracker left a 138-pixel-wide OCR box.
    /// </summary>
    [Fact]
    public void IdleGateAnimationStillRequiresAnOtherwiseEmptyTracker()
    {
        using var scene = Screen(View.IdleGate);
        foreach (var letter in new[] { "C", "U" })
        {
            var crop = $"hud.objectives[0] = rows[0].text = '{letter}'; rows[0].width = 138;";
            Assert.True(Removed(scene, crop), letter);
            Assert.False(Removed(scene, crop + "rows[0].width = 137"));
            Assert.False(Removed(scene, crop + "hud.objectives[0] = rows[0].text = 'Use the waypoint'"));
            const string button = "full.push({text:'B', x:26, y:162, width:71, height:74});";
            var overlap = crop + button;
            Assert.True(Removed(scene, overlap), letter);
            Assert.False(Removed(scene, overlap + "full[1].x += 20"));
            Assert.False(Removed(scene, overlap + "full[1].text = 'Explore'"));
            Assert.False(Removed(scene, overlap + button));
            Assert.False(Removed(scene, overlap + "full.push({text:'Go', x:65, y:232, width:30, height:18})"));

            // Identical OCR boxes with the journal itself missing.
            using var covered = scene.Clone();
            Cv2.Rectangle(covered, new Rect(46, 182, 20, 45), Scalar.Black, -1);
            Assert.False(Removed(covered, overlap));
        }

        // The final whole-screen observation before the patrol held at the gate.
        Assert.True(Removed(scene, "hud.objectives[0] = 'U'; Object.assign(rows[0], {text:'U', x:67, width:139, height:82})"));
    }

    /// <summary>Keep the objective when its lettering and the crystal overlap, even if OCR missed the words.</summary>
    [Fact]
    public void ActualQuestTextVetoesRemoval()
    {
        foreach (var landmark in new[] { View.GateOne, View.IdleGate, View.Digit })
        {
            using var quest = Screen(View.Quest);
            Assert.False(Removed(quest));

            foreach (var gold in new[] { true, false })
            {
                using var mask = quest.InRange(gold ? new Scalar(0, 155, 212) : new Scalar(225, 225, 225),
                    gold ? new Scalar(110, 255, 255) : Scalar.White);
                Assert.True(mask.CountNonZero() > 100);
                using var scene = Screen(landmark);
                quest.CopyTo(scene, mask);
                Assert.False(Removed(scene, atGuild: landmark == View.Digit));

                // Keep an intact landmark and place a single pixel of the
                // title or distance at the other end of the tracker crop.
                using var edge = Screen(landmark);
                Cv2.MinMaxLoc(mask, out _, out _, out _, out var point);
                edge.Set(314, 680, quest.At<Vec3b>(point.Y, point.X));
                var cropReading = landmark == View.IdleGate
                    ? "hud.objectives[0] = rows[0].text = 'U'; rows[0].width = 138;" +
                      "full.push({text:'B', x:26, y:162, width:71, height:74})"
                    : "";
                Assert.False(Removed(edge, cropReading, atGuild: landmark == View.Digit));
            }
        }
    }
}
