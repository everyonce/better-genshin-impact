using BetterGenshinImpact.Core.Llm;
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace BetterGenshinImpact.GameTask.AutoCombo.ComboBuild;

/// <summary>
/// 按自动连招的配置拉取模型列表，供设置页下拉选择。只读查询，不修改任何配置；请求部分见 <see cref="LlmModelListFetcher"/>。
/// </summary>
public static class AutoComboModelListFetcher
{
    /// <summary>
    /// 按服务商拉取模型名列表。失败时抛出带可读原因的异常，由调用方展示。
    /// </summary>
    public static Task<(List<string> Models, string? CorrectedEndpoint)> FetchAsync(string provider, string endpointText, string apiKey, CancellationToken ct)
    {
        // 与建树保持同一口径：发鱼站与用户的回环和内网端点不要求密钥，其余地址缺密钥只会拿到一个 401
        var (normalized, endpoint, key) = AutoComboLlmEndpoint.ForRequest(provider, endpointText, apiKey);
        // 发鱼站也是 OpenAI 兼容接口，但地址由程序内置，不尝试其他写法
        return LlmModelListFetcher.FetchAsync(LlmProvider.Normalize(normalized), endpoint, key,
            triesAlternatives: normalized == AutoComboLlmProvider.OpenAiCompatible, ct);
    }
}
