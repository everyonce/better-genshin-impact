using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using BetterGenshinImpact.Core.Recognition;
using BetterGenshinImpact.Core.Script.Dependence;
using BetterGenshinImpact.GameTask.Model.Area;
using Microsoft.ClearScript;
using Microsoft.ClearScript.V8;
using OpenCvSharp;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Offline comparison of the field scanner on original in-game pixels.</summary>
public sealed class FieldScanReplay : IDisposable
{
    /// <summary>Use the host's OpenCV and the patrol's actual glyph images.</summary>
    private readonly V8ScriptEngine _engine = new(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding
        | V8ScriptEngineFlags.EnableTaskPromiseConversion);

    /// <summary>Release both versions of the scanner with the script context.</summary>
    public void Dispose() => _engine.Dispose();

    /// <summary>Expose the synchronous scan inside the adapter without starting a capture or sending input.</summary>
    private void Load(string name, string script)
    {
        const string entry = "inventoryUiOnlyV1: function () {return inventoryUiOnly;},";
        Assert.Equal(2, script.Split(entry, StringSplitOptions.None).Length);
        var exposed = script.Replace(entry,
            """
            scan(o) {
                request = { mission:'navigation', objective:'Explore for Adventure Rank' };
                var bars = readEnemyBars(image, o.ocr, 'any', true, true, o.map);
                if (o.confirmed !== null && bars.length !== o.confirmed)
                    throw Error(o.id + ': expected ' + o.confirmed + ' enemy bars, found ' + bars.length);
                return enemyBarDiagnostic.fieldCandidates.length;
            },
            """ + entry);
        _engine.Execute($"var {name}=(function(){{\n" + exposed + "\nreturn createActOneAdapter('replay',{});})();");
    }

    /// <summary>Report time and number of ambiguous components using the saved OCR and pose. No OCR is rerun.</summary>
    [RecordedHudImages("BETTERGI_FIELD_SCAN_IMAGES")]
    public void ReadTheField()
    {
        var root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "User", "JsScript", "ActOnePilot"));
        var folder = Environment.GetEnvironmentVariable("BETTERGI_FIELD_SCAN_IMAGES")!;
        _engine.AddHostObject("file", new LimitedFile(root));
        _engine.AddHostObject("OpenCvSharp", new HostTypeCollection("OpenCvSharp"));
        _engine.AddHostType("RecognitionObject", typeof(RecognitionObject));

        // The older scanner and sample list come from a trusted local snapshot.
        var original = File.ReadAllBytes(Path.Combine(folder, "original.js"));
        using var source = JsonDocument.Parse(File.ReadAllText(Path.Combine(folder, "source.json")));
        Assert.Equal(source.RootElement.GetProperty("originalScannerSha256").GetString(),
            Convert.ToHexStringLower(SHA256.HashData(original)));
        Load("original", Encoding.UTF8.GetString(original));
        Load("proposed", File.ReadAllText(Path.Combine(root, "bgi.js")));
        using var corpus = JsonDocument.Parse(File.ReadAllText(Path.Combine(folder, "expected.json")));

        var results = new List<object>();
        var rng = new Random(101);
        foreach (var sample in corpus.RootElement.EnumerateArray())
        {
            var path = sample.GetProperty("png").GetString()!;
            int actual = sample.GetProperty("before").GetInt32(), expected = sample.GetProperty("after").GetInt32();
            using var img = new ImageRegion(Cv2.ImRead(path, ImreadModes.Unchanged), 0, 0);
            _engine.AddHostObject("image", img);
            using var observation = JsonDocument.Parse(File.ReadAllText(Path.ChangeExtension(path, ".json")));
            var o = observation.RootElement;
            _engine.Execute("var scene=" + JsonSerializer.Serialize(new
            {
                ocr = o.GetProperty("ocr"),
                map = o.GetProperty("map"),
                confirmed = sample.GetProperty("knownThreats"),
                id = Path.GetFileName(path)
            }));

            // Decode once. Warm both readers, then randomize their order on each pass.
            _engine.Evaluate("original.scan(scene)");
            _engine.Evaluate("proposed.scan(scene)");
            for (int pass = 0; pass < 8; pass++)
            {
                var oldFirst = rng.Next(2) == 0;
                foreach (var before in new[] { oldFirst, !oldFirst })
                {
                    var now = Stopwatch.GetTimestamp();
                    var count = (int)_engine.Evaluate(before ? "original.scan(scene)" : "proposed.scan(scene)");
                    var ms = Stopwatch.GetElapsedTime(now).TotalMilliseconds;
                    var wanted = before ? actual : expected;
                    Assert.True(wanted == count, $"{path} ({(before ? "before" : "after")}) expected {wanted}, got {count}");
                    results.Add(new { group = sample.GetProperty("group").GetString(), sample = Path.GetFileName(path), before, ms, count });
                }
            }
        }
        Assert.NotEmpty(results);
        File.WriteAllText(Path.Combine(folder, "measured.json"), JsonSerializer.Serialize(results));
    }
}
