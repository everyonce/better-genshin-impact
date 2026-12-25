using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
//using System.Linq;
using System.Text.Json;
using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.Helpers;
using OpenCvSharp;
using System.Text.Json.Serialization;
using BetterGenshinImpact.Core.Recognition.OpenCv.TemplateMatch;
using BetterGenshinImpact.GameTask.Common.BgiVision;

namespace BetterGenshinImpact.GameTask.Common.Map.Maps.Base;

using static MiniMapMatchConfig;
public class BaseMapLayerByTemplateMatch
{
    public string LayerGroupId { get; set; } = string.Empty;
    public string LayerId { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public float Scale { get; set; } = 1;
    public int Floor { get; set; } = 0;
    public float Top { get; set; } = 0;
    public float Left { get; set; } = 0;
    public bool IsOverSize  { get; set; } = false;
    [JsonIgnore]
    public required FastSqDiffMatcher CoarseColorMatcher; // 小尺寸彩图

    /// <summary>Retain the detail pixels of a layer once it has matched the minimap.</summary>
    private volatile Mat? _fineGrayMap;

    /// <summary>Allow only one reader to decode a potentially large layer.</summary>
    private readonly object _fineGrayMapLock = new();

    /// <summary>Location of the detail image paired with this layer's overview.</summary>
    private string? _fineGrayMapPath;

    /// <summary>The detail image used by exact position matching.</summary>
    [JsonIgnore]
    public Mat FineGrayMap // 大尺寸灰度图
    {
        get { lock (_fineGrayMapLock) return _fineGrayMap ??= ReadDetail(); }
        set { lock (_fineGrayMapLock) _fineGrayMap = value; }
    }

    /// <summary>Load the detail image. A failed read can be retried after an asset repair.</summary>
    private Mat ReadDetail()
    {
        if (_fineGrayMapPath is null)
            return new Mat();

        var detail = Bv.ImRead(_fineGrayMapPath, ImreadModes.Grayscale);
        if (!detail.Empty())
            return detail;

        detail.Dispose();
        throw new InvalidDataException($"Cannot decode the detail image for {LayerId}.");
    }

    /// <summary>Stop speculating on a failed file and leave retries to actual requests for this layer.</summary>
    private volatile bool _failedPrefetch;

    /// <summary>Use the overview's bounds to find unloaded neighbours on the current floor.</summary>
    internal bool ShouldPrefetch(Point2f position, int floor)
    {
        if (Floor != floor || _fineGrayMap is not null || _fineGrayMapPath is null || _failedPrefetch)
            return false;

        return _overviewBounds.Contains(WorldToMap(position, RoughZoom));
    }

    /// <summary>Bounds, in pixels, of the overview used for coarse matching.</summary>
    private Rect _overviewBounds;

    /// <summary>Prepare pixels that might be needed when leaving the current layer.</summary>
    internal void Prefetch()
    {
        try
        {
            _ = FineGrayMap;
        }
        catch (Exception ex)
        {
            _failedPrefetch = true;
            Debug.WriteLine($"Map detail prefetch failed for {LayerId}: {ex.Message}");
        }
    }
    
    public void LoadLayer(string layerDir)
    {
        SpeedTimer speedTimer = new($"Loading map images for {LayerId}");
        var colorMapFileName = LayerId + "_color" + ".webp";
        var colorMapPath = Path.Combine(layerDir, colorMapFileName);
        using var coarseColorMap = Bv.ImRead(colorMapPath)?? throw new Exception($"Failed to load color map layer {LayerId}");
        speedTimer.Record("Overview image for coarse matching");
        CoarseColorMatcher = new FastSqDiffMatcher(coarseColorMap, new Size(52, 52));
        var grayMapFileName = LayerId + "_gray" + (IsOverSize ? ".png" : ".webp");
        lock (_fineGrayMapLock)
        {
            // Only the winning overview needs full-resolution pixels for this position.
            _fineGrayMapPath = Path.GetFullPath(Path.Combine(layerDir, grayMapFileName));
            _fineGrayMap = null;
            _failedPrefetch = false;
            _overviewBounds = new Rect(0, 0, coarseColorMap.Width, coarseColorMap.Height);
        }
        speedTimer.Record("Overview matcher prepared");
        speedTimer.DebugPrint();
    }

    public static List<BaseMapLayerByTemplateMatch> LoadLayers(SceneBaseMapByTemplateMatch sceneBaseMap)
    {
        var layers = new List<BaseMapLayerByTemplateMatch>();
        var layerDir = Path.Combine(Global.Absolute(@"Assets\Map\"), sceneBaseMap.Type.ToString());
        if (!Directory.Exists(layerDir))
        {
            return layers;
        }
        // TemplateMatch 描述文件统一放在场景目录顶层；子目录可能包含 SIFT 等其他格式的 JSON 清单。
        var jsonFiles = Directory.GetFiles(layerDir, "*.json", SearchOption.TopDirectoryOnly);
        foreach (var jsonFile in jsonFiles)
        {
            var json = File.ReadAllText(jsonFile);
            var tempLayers = JsonSerializer.Deserialize<List<BaseMapLayerByTemplateMatch>>(json) ?? throw new Exception("Failed to deserialize JSON.");
            layers.AddRange(tempLayers);
        }
        foreach (var layer in layers)
        {
            layer.LoadLayer(layerDir);
        }
        return layers;
    }
    
    public (Point2f, double) RoughMatch(Mat[] maskedMiniMaps, Mat maskF)
    {
        var (pos, val) = CoarseColorMatcher.Match(maskedMiniMaps, maskF);
        return (MapToWorld(pos, RoughZoom, RoughSize), val);
    }

    public (Point2f, double) RoughMatch(Mat[] maskedMiniMaps, Mat maskF, Point2f preLoc, int[]? channels = null)
    {
        return RoughMatch(maskedMiniMaps, maskF, preLoc, RoughSearchRadius, channels);
    }

    public (Point2f, double) RoughMatch(Mat[] maskedMiniMaps, Mat maskF, Point2f preLoc, int searchRadius, int[]? channels = null)
    {
        var roughPos = WorldToMap(preLoc, RoughZoom);
        var rect = GetRect(roughPos, (int)(searchRadius * Scale), RoughSize).Intersect(new Rect(0, 0, CoarseColorMatcher.Source[0].Width, CoarseColorMatcher.Source[0].Height));
        if (rect.Width < RoughSize || rect.Height < RoughSize)
        {
            return (default, -1);
        }
        var (pos, val) = CoarseColorMatcher.Match(maskedMiniMaps, maskF, rect, channels);
        return (MapToWorld(rect.TopLeft + pos, RoughZoom, RoughSize), val);
    }
    
    // 精确匹配直接返回世界坐标
    public (Point2f, double) ExactMatch(Mat miniMap, Mat mask, Point2f preLoc, TemplateMatchModes mode = TemplateMatchModes.SqDiff)
    {
        var detail = FineGrayMap;
        var exactPos = WorldToMap(preLoc, ExactZoom);
        var rect = GetRect(exactPos, ExactSearchRadius, ExactSize).Intersect(new Rect(0, 0, detail.Width, detail.Height));
        if (rect.Width < ExactSize || rect.Height < ExactSize)
        {
            return (default, -1);
        }
        using var bigMap = detail[rect];
        var (pos, val) = TemplateMatchHelper.MatchTemplateSubPix(bigMap, miniMap, mode, mask);
        return (MapToWorld( rect.TopLeft + pos, ExactZoom, ExactSize), val);
    }

    private static Rect GetRect(Point loc, int halfSide, int miniMapSize)
    {
        return new Rect(loc.X - halfSide - miniMapSize / 2, loc.Y - halfSide - miniMapSize / 2, halfSide * 2 + miniMapSize, halfSide * 2 + miniMapSize);
    }

    private Point WorldToMap(Point2f pos, float zoom)
    {
        return new Point((int)Math.Round((Left - pos.X) * Scale / zoom), (int)Math.Round((Top - pos.Y) * Scale / zoom));
    }
    private Point2f MapToWorld(Point2f pos, float zoom, int miniMapSize)
    {
        return new Point2f(Left - (pos.X + miniMapSize / 2.0f) * zoom / Scale ,  Top - (pos.Y + miniMapSize / 2.0f ) * zoom / Scale);
    }
}
