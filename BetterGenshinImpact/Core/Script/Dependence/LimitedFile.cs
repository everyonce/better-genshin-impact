using BetterGenshinImpact.Core.Script.Utils;
using BetterGenshinImpact.Core.Config;
using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using OpenCvSharp;
using System.Linq;
using BetterGenshinImpact.GameTask.Common;
using Microsoft.Extensions.Logging;

namespace BetterGenshinImpact.Core.Script.Dependence;

public class LimitedFile(string rootPath)
{
    /// <summary>At most two script image copies may be pending across file instances.</summary>
    private static readonly CaptureWriteQueue _imageWriteQueue = new(2);

    private readonly CaptureImageWriter _captureWriter = new();
    public int CaptureStorageVersion => 1;
    public void PinCaptureEvidence(string session, int frame) => new CaptureRetention(rootPath).Pin(session, frame);
    /// <summary>
    /// 读取指定文件夹内所有文件和文件夹的路径（非递归方式）。
    /// 目录不存在时返回空数组
    /// </summary>
    /// <param name="folderPath">文件夹路径（相对于根目录）</param>
    /// <returns>文件夹内所有文件和文件夹的路径数组</returns>
    public string[] ReadPathSync(string folderPath)
    {
        try
        {
            // 对传入的文件夹路径进行标准化
            string fullPath = NormalizePath(folderPath);

            if (!Directory.Exists(fullPath))
            {
                TaskControl.Logger.LogError("ReadPathSync directory does not exist: {Path}", fullPath);
                return Array.Empty<string>();
            }

            // 获取指定文件夹下的所有文件（非递归）
            string[] files = Directory.GetFiles(fullPath, "*", SearchOption.TopDirectoryOnly);

            // 获取指定文件夹下的所有子文件夹（非递归）
            string[] directories = Directory.GetDirectories(fullPath, "*", SearchOption.TopDirectoryOnly);

            // 合并文件和文件夹路径
            string[] combined = files.Concat(directories).ToArray();

            // 将绝对路径转换为相对于 rootPath 的相对路径
            return combined.Select(path => Path.GetRelativePath(rootPath, path)).ToArray();
        }
        catch (Exception ex)
        {
            TaskControl.Logger.LogError("ReadPathSync failed: {Message}", ex.Message);
            return Array.Empty<string>();
        }
    }

    /// <summary>
    /// 创建指定路径的目录，如果已存在则跳过
    /// </summary>
    /// <param name="folderPath">文件夹路径（相对于根目录）</param>
    /// <returns>是否创建成功或目录已存在</returns>
    public bool CreateDirectory(string folderPath)
    {
        try
        {
            // 对传入的文件夹路径进行标准化
            string fullPath = NormalizePath(folderPath);
            // 如果目录不存在，自动创建
            if (!Directory.Exists(fullPath)){Directory.CreateDirectory(fullPath);}
            return true;
        }
        catch (Exception ex)
        {
            TaskControl.Logger.LogError("CreateDir failed: {Message}", ex.Message);
            return false;
        }
    }

    /// <summary>
    /// 判断指定路径是否为文件夹。
    /// </summary>
    /// <param name="path">文件或文件夹路径（相对于根目录）。</param>
    /// <returns>如果该路径是文件夹则返回 true，否则返回 false。</returns>
    public bool IsFolder(string path)
    {
        try
        {
            // 对传入的路径进行标准化处理
            string normalizedPath = NormalizePath(path);

            // 使用 Directory.Exists 判断标准化路径是否为文件夹
            return Directory.Exists(normalizedPath);
        }
        catch (Exception ex)
        {
            // 记录异常并返回 false
            TaskControl.Logger.LogError("IsFolder failed: {Message}", ex.Message);
            return false;
        }
    }

    /// <summary>
    /// 判断指定路径是否为文件
    /// </summary>
    /// <param name="path">文件路径（相对于根目录）</param>
    /// <returns>如果是文件则返回 true，否则返回 false</returns>
    public bool IsFile(string path)
    {
        try
        {
            string normalizedPath = NormalizePath(path);
            return File.Exists(normalizedPath);
        }
        catch (Exception ex)
        {
            TaskControl.Logger.LogError("IsFile failed: {Message}", ex.Message);
            return false;
        }
    }

    /// <summary>
    /// 判断指定的文件或目录是否存在
    /// </summary>
    /// <param name="path">文件或目录路径（相对于根目录）</param>
    /// <returns>如果存在返回 true，否则返回 false</returns>
    public bool IsExists(string path)
    {
        try
        {
            string normalizedPath = NormalizePath(path);
            return File.Exists(normalizedPath) || Directory.Exists(normalizedPath);
        }
        catch (Exception ex)
        {
            TaskControl.Logger.LogError("IsExists failed: {Message}", ex.Message);
            return false;
        }
    }

    /// <summary>
    /// Normalize and validate a path.
    /// </summary>
    private string NormalizePath(string path)
    {
        return ScriptUtils.NormalizePath(rootPath, path);
    }

    /// <summary>
    /// Read all text from a file.
    /// </summary>
    /// <param name="path">File path.</param>
    /// <returns>Text read from file.</returns>
    public string ReadTextSync(string path)
    {
        try
        {
            path = NormalizePath(path);
            return File.ReadAllText(path);
        }
        catch (Exception ex)
        {
            // 记录异常并返回空字符串
            TaskControl.Logger.LogError("ReadTextSync failed: {Message}", ex.Message);
            return string.Empty;
        }
    }

    /// <summary>
    /// Read all text from a file.
    /// </summary>
    /// <param name="path">File path.</param>
    /// <returns>Text read from file.</returns>
    public async Task<string> ReadText(string path)
    {
        try
        {
            path = NormalizePath(path);
            var ret = await File.ReadAllTextAsync(path);
            return ret;
        }
        catch (Exception ex)
        {
            // 记录异常并返回空字符串
            TaskControl.Logger.LogError("ReadText failed: {Message}", ex.Message);
            return string.Empty;
        }
    }

    /// <summary>
    /// Read all text from a file.
    /// </summary>
    /// <param name="path">File path.</param>
    /// <param name="callbackFunc">Callback function.</param>
    /// <returns>Text read from file.</returns>
    public async Task<string> ReadText(string path, dynamic callbackFunc)
    {
        try
        {
            path = NormalizePath(path);
            var ret = await File.ReadAllTextAsync(path);
            callbackFunc(null, ret);
            return ret;
        }
        catch (Exception ex)
        {
            callbackFunc(ex.ToString(), null);
            return string.Empty;
        }
    }
    
    /// <summary>
    /// 读取Mat图片
    /// </summary>
    /// <param name="path"></param>
    /// <returns></returns>
    public Mat ReadImageMatSync(string path)
    {
        try
        {
            path = NormalizePath(path);
            using var stream = File.OpenRead(path);
            var mat = Mat.FromStream(stream, ImreadModes.Color);
            return mat;
        }
        catch (Exception ex)
        {
            // 记录异常并返回空的Mat
            TaskControl.Logger.LogError("ReadImageMatSync failed: {Message}", ex.Message);
            return new Mat();
        }
    }
    
    /// <summary>
    /// 读取图像文件为Mat对象，并调整到指定尺寸
    /// </summary>
    /// <param name="path">图像文件路径</param>
    /// <param name="width">调整后的宽度</param>
    /// <param name="height">调整后的高度</param>
    /// <param name="interpolation">插值算法，默认为双线性插值(1)</param>
    /// <returns>调整尺寸后的Mat图像对象</returns>
    /// <remarks>
    /// 支持的插值算法：
    /// <list type="bullet">
    /// <item><description>最近邻插值 (0)</description></item>
    /// <item><description>双线性插值 (1) - 默认</description></item>
    /// <item><description>双三次插值 (2)</description></item>
    /// <item><description>像素区域关系重采样 (3)</description></item>
    /// <item><description>Lanczos插值 (4)</description></item>
    /// <item><description>精确双线性插值 (5)</description></item>
    /// </list>
    /// </remarks>
    public Mat ReadImageMatWithResizeSync(string path, double width, double height, int interpolation = 1)
    {
        try
        {
            if (width <= 0 || height <= 0)
            {
                throw new Exception("ReadImageMatWithResizeSync: width and height must be positive.");
            }

            if (interpolation is < 0 or > 5)
            {
                throw new Exception($"ReadImageMatWithResizeSync: unsupported interpolation algorithm {interpolation}.");
            }

            path = NormalizePath(path);
            using var stream = File.OpenRead(path);
            using var mat = Mat.FromStream(stream, ImreadModes.Color);
            var rsz = new Mat();
            Cv2.Resize(mat, rsz, new Size(width, height), 0, 0, (InterpolationFlags)interpolation);
            return rsz;
        }
        catch (Exception ex)
        {
            // 记录异常并返回空的Mat
            TaskControl.Logger.LogError("ReadImageMatWithResizeSync failed: {Message}", ex.Message);
            return new Mat();
        }
    }

    
    /// <summary>
    /// 允许的文件扩展名白名单
    /// </summary>
    private readonly string[] _allowedExtensions = [".txt", ".json", ".jsonl", ".log", ".csv", ".xml", ".html", ".css", ".png", ".jpg", ".jpeg", ".bmp", ".tiff", ".webp"];
    
    /// <summary>
    /// 最大允许的文件大小（字节）
    /// </summary>
    private const long MaxFileSize = 999 * 1024 * 1024; // 999 MB
    
    /// <summary>
    /// 验证路径和内容是否合法，并确保目录存在
    /// </summary>
    /// <param name="path">文件路径</param>
    /// <param name="content">要写入的内容，如果为null则只验证路径</param>
    /// <returns>是否合法</returns>
    private bool IsValid(string path, string? content = null)
    {
        try
        {
            // 验证文件扩展名
            string extension = Path.GetExtension(path).ToLower();
            if (!Array.Exists(_allowedExtensions, ext => ext == extension))
            {
                return false;
            }
            
            // 确保目录存在
            var normalizedPath = NormalizePath(path);
            string? directoryPath = Path.GetDirectoryName(normalizedPath);
            if (!string.IsNullOrEmpty(directoryPath) && !Directory.Exists(directoryPath))
            {
                Directory.CreateDirectory(directoryPath);
            }
            
            // 如果提供了内容，验证内容是否合法
            if (content != null)
            {
                // 检查文件大小
                if (content.Length > MaxFileSize)
                {
                    return false;
                }
            }
            
            return true;
        }
        catch (Exception ex)
        {
            // 记录异常并返回 false
            TaskControl.Logger.LogError("IsValid failed: {Message}", ex.Message);
            return false;
        }
    }
    
    /// <summary>
    /// 同步写入文本到文件
    /// </summary>
    /// <param name="path">文件路径</param>
    /// <param name="content">要写入的内容</param>
    /// <param name="append">是否追加到文件末尾，默认为false（覆盖）</param>
    /// <returns>是否写入成功</returns>
    public bool WriteTextSync(string path, string content, bool append = false)
    {
        try
        {
            path = NormalizePath(path);
            if (!IsValid(path, content))
            {
                return false;
            }

            // Reports and replay receipts also accumulate across listener sessions.
            // Refuse growth rather than deleting evidence or replay protection.
            bool durableJson = false;
            if (string.Equals(Path.GetFileName(Path.TrimEndingDirectorySeparator(rootPath)), "ActOnePilot", StringComparison.OrdinalIgnoreCase))
            {
                var relative = Path.GetRelativePath(rootPath, path).Replace('\\', '/');
                var tree = relative.Split('/')[0];
                if (tree is "reports" or "receipts")
                {
                    var bytes = System.Text.Encoding.UTF8.GetByteCount(content);
                    CaptureStorageBudget.Check(Path.Combine(rootPath, tree), bytes, maxBytes: 64L * 1024 * 1024);
                    durableJson = !append && Path.GetExtension(path).Equals(".json", StringComparison.OrdinalIgnoreCase);
                }
            }

            if (durableJson)
            {
                CaptureReportWriter.Replace(path, content);
            }
            else if (append && File.Exists(path))
            {
                File.AppendAllText(path, content);
            }
            else
            {
                File.WriteAllText(path, content);
            }
            if (Path.GetExtension(path).Equals(".json", StringComparison.OrdinalIgnoreCase) && CaptureImageWriter.Applies(rootPath, path))
                new CaptureRetention(rootPath).RegisterMetadata(path, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(content))));
            return true;
        }
        catch (Exception ex)
        {
            TaskControl.Logger.LogError(ex, "WriteTextSync failed for {Path}", path);
            return false;
        }
    }
    
    /// <summary>
    /// 异步写入文本到文件
    /// </summary>
    /// <param name="path">文件路径</param>
    /// <param name="content">要写入的内容</param>
    /// <param name="append">是否追加到文件末尾，默认为false（覆盖）</param>
    /// <returns>是否写入成功</returns>
    public async Task<bool> WriteText(string path, string content, bool append = false)
    {
        try
        {
            path = NormalizePath(path);
            if (!IsValid(path, content))
            {
                return false;
            }
            
            if (append && File.Exists(path))
            {
                await File.AppendAllTextAsync(path, content);
            }
            else
            {
                await File.WriteAllTextAsync(path, content);
            }
            return true;
        }
        catch
        {
            return false;
        }
    }
    
    /// <summary>
    /// 异步写入文本到文件（带回调）
    /// </summary>
    /// <param name="path">文件路径</param>
    /// <param name="content">要写入的内容</param>
    /// <param name="callbackFunc">回调函数</param>
    /// <param name="append">是否追加到文件末尾，默认为false（覆盖）</param>
    /// <returns>是否写入成功</returns>
    public async Task<bool> WriteText(string path, string content, dynamic callbackFunc, bool append = false)
    {
        try
        {
            path = NormalizePath(path);
            if (!IsValid(path, content))
            {
                callbackFunc("The path or file contents are invalid.", null);
                return false;
            }
            
            if (append && File.Exists(path))
            {
                await File.AppendAllTextAsync(path, content);
            }
            else
            {
                await File.WriteAllTextAsync(path, content);
            }
            callbackFunc(null, true);
            return true;
        }
        catch (Exception ex)
        {
            callbackFunc(ex.ToString(), null);
            return false;
        }
    }
    
    /// <summary>
    /// 同步写入图片到文件（默认PNG格式）
    /// </summary>
    /// <param name="path">文件路径</param>
    /// <param name="mat">OpenCV Mat对象</param>
    /// <returns>是否写入成功</returns>
    public bool WriteImageSync(string path, Mat mat) => WriteImage(path, mat, null);

    /// <summary>All callers use the same encoder, immutable-path checks and storage quotas.</summary>
    private bool WriteImage(string path, Mat mat, CaptureWriteTiming? timing)
    {
        try
        {
            // 自动追加.png后缀
            path = EnsureImageExtension(path);
            path = NormalizePath(path);
            if (!IsValidImagePath(path))
            {
                return false;
            }

            // 确保目录存在
            string? directoryPath = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(directoryPath) && !Directory.Exists(directoryPath))
            {
                Directory.CreateDirectory(directoryPath);
            }

            // 使用OpenCV保存图片（默认PNG格式）
            if (CaptureImageWriter.Applies(rootPath, path))
            {
                // Admission control runs before encoding and again for the exact payload.
                CaptureStorageBudget.Check(Path.Combine(rootPath, "observations"), CaptureStorageBudget.FrameReserveBytes);
                timing?.Finished("preflight");
                var encoded = CaptureImageWriter.Encode(rootPath, mat, timing);
                _captureWriter.Write(rootPath, path, encoded, timing: timing);
            }
            else Cv2.ImWrite(path, mat);
            return true;
        }
        catch (Exception ex)
        {
            // 记录异常并返回 false
            TaskControl.Logger.LogError("WriteImageSync failed: {Message}", ex.Message);
            return false;
        }
    }
    
    /// <summary>
    /// Copies the image immediately and writes it in the background. Await true before
    /// publishing a proof that references its path. Capacity or storage refusal returns false.
    /// Existing path, immutable evidence, and storage-budget rules still apply.
    /// </summary>
    public Task<bool> WriteImageAsync(string path, Mat mat) => QueueImage(path, mat, null);

    /// <summary>Return the write result and timings for this particular screenshot to the script.</summary>
    public Task<string> WriteImageWithTimingAsync(string path, Mat mat) =>
        WriteMeasured(path, mat, false);

    /// <summary>Opt in to a 50/50 comparison of writes with and without read-ahead.</summary>
    public Task<string> CompareImageWritesAsync(string path, Mat mat) =>
        WriteMeasured(path, mat, Random.Shared.Next(2) == 0);

    /// <summary>Measure both arms in the same bounded writer, with identical verification.</summary>
    private async Task<string> WriteMeasured(string path, Mat mat, bool readAhead)
    {
        var timing = new CaptureWriteTiming { ReadAhead = readAhead };
        var saved = await QueueImage(path, mat, timing).ConfigureAwait(false);
        return timing.Report(saved);
    }

    /// <summary>Persist the exact original pixels of an accepted walking frame and report write timings.</summary>
    public async Task<string> WriteWalkingFrameAsync(string path, WalkingFrame frame)
    {
        var timing = new CaptureWriteTiming();
        var saved = false;
        try
        {
            path = NormalizePath(EnsureImageExtension(path));
            if (IsValidImagePath(path) && CaptureImageWriter.Applies(rootPath, path) &&
                Path.GetExtension(path).Equals(".png", StringComparison.OrdinalIgnoreCase) &&
                frame.OriginalPng is { } png)
            {
                // Keep only these immutable bytes alive for the write. Script may dispose the frame
                // immediately. The writer rechecks the parent, exact quota and retention at commit.
                saved = await _imageWriteQueue.TryWriteEncodedAsync(() =>
                {
                    timing.Finished("dispatch");
                    _captureWriter.Write(rootPath, path, png, timing: timing);
                    return true;
                }).ConfigureAwait(false);
            }
        }
        catch (Exception ex)
        {
            // A failed file write may be reported before the app's UI services exist.
            Serilog.Log.Error(ex, "Could not save walking frame");
        }

        return timing.Report(saved);
    }

    /// <summary>Share the bounded worker and refusal handling with unmeasured writes.</summary>
    private async Task<bool> QueueImage(string path, Mat mat, CaptureWriteTiming? timing)
    {
        try
        {
            // Validate before allocating a native image. WriteImage validates again
            // on the worker and retains the existing encoding and evidence guarantees.
            var validatedPath = NormalizePath(EnsureImageExtension(path));
            if (!IsValidImagePath(validatedPath)) return false;
            return await _imageWriteQueue.TryWriteAsync(mat, snapshot =>
            {
                timing?.Finished("dispatch");
                return WriteImage(path, snapshot, timing);
            }).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            TaskControl.Logger.LogError("WriteImageAsync failed: {Message}", ex.Message);
            return false;
        }
    }

    /// <summary>
    /// 确保图片路径有正确的扩展名，如果没有则自动追加.png
    /// </summary>
    /// <param name="path">文件路径</param>
    /// <returns>带有正确扩展名的路径</returns>
    private string EnsureImageExtension(string path)
    {
        string extension = Path.GetExtension(path).ToLower();
        string[] imageExtensions = [".png", ".jpg", ".jpeg", ".bmp", ".tiff", ".webp"];
        
        // 如果已经有图片扩展名，直接返回
        if (Array.Exists(imageExtensions, ext => ext == extension))
        {
            return path;
        }
        
        // 如果没有扩展名，自动追加.png
        return path + ".png";
    }
    
    /// <summary>
    /// 验证图片路径是否合法
    /// </summary>
    /// <param name="path">文件路径</param>
    /// <returns>是否合法</returns>
    private bool IsValidImagePath(string path)
    {
        // 验证文件扩展名
        string extension = Path.GetExtension(path).ToLower();
        string[] imageExtensions = [".png", ".jpg", ".jpeg", ".bmp", ".tiff", ".webp"];
        
        if (!Array.Exists(imageExtensions, ext => ext == extension))
        {
            return false;
        }
        
        return true;
    }
	
	/// <summary>
    /// 重命名文件或文件夹（相对于根目录）
    /// </summary>
    /// <param name="oldPath">原路径</param>
    /// <param name="newPath">新路径</param>
    /// <returns>是否重命名成功</returns>
    public bool RenamePathSync(string oldPath, string newPath)
    {
        try
        {
            // 标准化路径
            oldPath = NormalizePath(oldPath);
            newPath = NormalizePath(newPath);

            // 检查原路径是否存在
            if (!File.Exists(oldPath) && !Directory.Exists(oldPath))
            {
                TaskControl.Logger.LogError("RenamePathSync failed: source path does not exist: {Path}", oldPath);
                return false;
            }

            //验证扩展名合法性
            if (File.Exists(oldPath) && !IsValid(newPath))
            {
                TaskControl.Logger.LogError("RenamePathSync failed: destination file path is invalid: {Path}", newPath);
                return false;
            }

            // 确保目标目录存在
            string? directoryPath = Path.GetDirectoryName(newPath);
            if (!string.IsNullOrEmpty(directoryPath) && !Directory.Exists(directoryPath))
            {
                Directory.CreateDirectory(directoryPath);
            }

            // 执行重命名
            Directory.Move(oldPath, newPath);

            return true;
        }
        catch (Exception ex)
        {
            TaskControl.Logger.LogError("RenamePathSync failed: {Message}", ex.Message);
            return false;
        }
    }

    /// <summary>
    /// 删除文件或文件夹（相对于根目录），文件夹为递归删除
    /// </summary>
    /// <param name="path">文件或文件夹路径（相对于根目录）</param>
    /// <returns>是否删除成功</returns>
    public bool DeletePathSync(string path)
    {
        try
        {
            // 标准化路径
            path = NormalizePath(path);

            // 禁止删除根目录本身
            if (string.Equals(
                    Path.TrimEndingDirectorySeparator(path),
                    Path.TrimEndingDirectorySeparator(rootPath),
                    StringComparison.OrdinalIgnoreCase
            ))
            {
                TaskControl.Logger.LogError("DeletePathSync 异常: DeletePathSync 拒绝删除根目录 {Path}，这样你会消失的！", path);
                return false;
            }

            // 文件夹递归删除
            if (Directory.Exists(path))
            {
                Directory.Delete(path, true);
                return true;
            }

            if (File.Exists(path))
            {
                File.Delete(path);
                return true;
            }

            TaskControl.Logger.LogError("DeletePathSync 异常: 路径不存在 {Path}", path);
            return false;
        }
        catch (Exception ex)
        {
            TaskControl.Logger.LogError("DeletePathSync 异常: {Message}", ex.Message);
            return false;
        }
    }
}
