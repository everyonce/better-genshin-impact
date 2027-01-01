using BetterGenshinImpact.Core.Llm;
using BetterGenshinImpact.GameTask.AutoCombo.ComboBuild.FishRelief;
using System;

namespace BetterGenshinImpact.GameTask.AutoCombo.ComboBuild;

/// <summary>
/// 自动连招所用服务地址的解析与校验。
///
/// 建树客户端与模型列表拉取共用同一份判定，避免两处对「地址能不能用」给出不同结论。
/// </summary>
public static class AutoComboLlmEndpoint
{
    /// <summary>
    /// 解析并校验服务地址。
    /// 发鱼站始终使用内置网关地址（忽略配置中可能残留的地址，含历史本机联调地址）；
    /// OpenAI 兼容端点必填；Anthropic 允许留空（返回 null，表示使用官方地址）。
    /// 自定义公网端点必须使用 HTTPS。回环和内网地址允许使用 HTTP。请求发鱼站内置地址时不携带用户密钥。
    /// </summary>
    public static Uri? Resolve(string endpointText, string provider, out bool isLoopback)
    {
        if (provider == AutoComboLlmProvider.FishRelief)
        {
            // 发鱼站由客户端内置地址，用户无需填写；配置里的旧值保留但不再生效
            return LlmEndpoint.Parse(FishReliefGateway.DefaultEndpoint, out isLoopback, allowsInsecure: true);
        }

        if (string.IsNullOrWhiteSpace(endpointText))
        {
            if (provider == AutoComboLlmProvider.OpenAiCompatible)
            {
                throw new Exception("Enter an endpoint in Task Settings under Auto Combo.");
            }

            isLoopback = false;
            return null;
        }

        Uri endpoint;
        try
        {
            endpoint = new Uri(endpointText.Trim());
        }
        catch (UriFormatException e)
        {
            throw new ArgumentException("Enter a valid absolute URL for the Auto Combo endpoint.", nameof(endpointText), e);
        }

        var error = AutoComboEndpointValidator.GetValidationError(endpoint, out isLoopback);
        if (error is not null)
            throw new InvalidOperationException($"This Auto Combo endpoint cannot be used because {error}.");
        return endpoint;
    }

    /// <summary>
    /// 是否需要配置密钥：发鱼站由网关统一鉴权，客户端密钥可留空；本机回环地址同样豁免（本地中转/本地模型）。
    /// </summary>
    public static bool RequiresApiKey(string provider, bool isLoopback)
    {
        return provider != AutoComboLlmProvider.FishRelief && !isLoopback;
    }

    /// <summary>
    /// Resolve the endpoint and its credential together for both chat and model discovery.
    /// </summary>
    internal static (string Provider, Uri? Endpoint, string ApiKey) ForRequest(
        string provider, string endpointText, string configuredKey)
    {
        var normalized = AutoComboLlmProvider.Normalize(provider);
        var endpoint = Resolve(endpointText, normalized, out var local);

        // The built-in HTTP gateway is anonymous. Switching providers can
        // leave a private API key in settings. Never forward it here.
        var key = normalized == AutoComboLlmProvider.FishRelief ? string.Empty : configuredKey;
        if (string.IsNullOrWhiteSpace(key) && RequiresApiKey(normalized, local))
            throw new InvalidOperationException("Add an API key for this provider in Task Settings under Auto Combo.");

        return (normalized, endpoint, key);
    }
}
