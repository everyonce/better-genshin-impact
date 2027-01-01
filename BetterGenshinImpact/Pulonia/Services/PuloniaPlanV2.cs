using System;
using System.Collections.Generic;
using System.Linq;
using BetterGenshinImpact.Pulonia.Models;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace BetterGenshinImpact.Pulonia.Services;

/// <summary>
/// Translates version 2 shared plans whose execution choices survive the upgrade.
/// Changes only the JSON tree passed to the plan reader. The store validates
/// the result and backs up the original document before publishing it.
/// </summary>
internal static class PuloniaPlanV2
{
    /// <summary>The version that embedded account bindings and host settings.</summary>
    public const int SchemaVersion = 2;

    /// <summary>Fields a version 2 plan can own.</summary>
    private static readonly HashSet<string> _planKeys = new(StringComparer.Ordinal)
    {
        "id", "schema_version", "revision", "name", "description", "purpose", "root_task", "triggers",
        "accounts"
    };

    /// <summary>Executable fields of a version 2 node after separating its tree presentation.</summary>
    private static readonly HashSet<string> _nodeKeys = new(StringComparer.Ordinal)
    {
        "id", "name", "task_type", "path", "resource", "resource_version", "is_enabled", "parameters",
        "children", "repeat_count", "preset_id", "policy", "source", "parameter_overrides"
    };

    /// <summary>Fields used to locate a script or another plan in version 2.</summary>
    private static readonly HashSet<string> _sourceKeys = new(StringComparer.Ordinal)
    {
        "kind", "plan_id", "path", "resource", "task_type", "recursive", "version"
    };

    /// <summary>Fields used to handle a failure in version 2.</summary>
    private static readonly HashSet<string> _policyKeys = new(StringComparer.Ordinal)
    {
        "timeout_seconds", "failure_behavior", "max_retries", "retry_delay_seconds"
    };

    /// <summary>Check where the plan could run before translating any steps.</summary>
    public static void Upgrade(JObject plan)
    {
        CheckKeys(plan, _planKeys);
        RemoveEmptyList(plan, "accounts", "Recreate the plan's ordered account and preset selections first.");
        RemoveEmptyList(plan, "triggers", "Review the target accounts for this schedule or hotkey before importing.");
        if (plan["root_task"] is not JObject root)
            throw Unsupported("root_task", "Expected a task.");

        UpgradeNode(root);
        plan["schema_version"] = PuloniaTaskPlan.CurrentSchemaVersion;
    }

    /// <summary>Identify the first setting that would be lost.</summary>
    private static JsonSerializationException Unsupported(string path, string reason) =>
        new($"Cannot automatically upgrade version 2 plan. Check {path}. {reason} The original is unchanged.");

    /// <summary>Keep fields added in later formats from changing the meaning of a version 2 file.</summary>
    private static void CheckKeys(JObject obj, HashSet<string> allowed)
    {
        foreach (var field in obj.Properties())
            if (!allowed.Contains(field.Name))
                throw Unsupported(field.Path, "Unknown field.");
    }

    /// <summary>Replace omitted or empty selections with the corresponding empty default.</summary>
    private static void RemoveEmptyList(JObject obj, string key, string reason)
    {
        if (obj.Property(key) is not { } field) return;
        if (field.Value is not JArray { Count: 0 }) throw Unsupported(field.Path, reason);
        field.Remove();
    }

    /// <summary>One Dragon plans can implicitly select a profile in the old scheduler.</summary>
    public static void CheckPurpose(PuloniaTaskPlan plan)
    {
        if (plan.Purpose != PuloniaTaskPlanPurpose.General)
            throw Unsupported("purpose", "Map the One Dragon plan's default account first.");
    }

    /// <summary>The new executor would lose an explicit preset or resource version.</summary>
    private static void RemoveUnset(JObject obj, string key, string reason)
    {
        if (obj.Property(key) is not { } field) return;
        if (field.Value.Type != JTokenType.Null) throw Unsupported(field.Path, reason);
        field.Remove();
    }

    /// <summary>Visit executable nodes only. Script parameters may contain lookalike JSON.</summary>
    private static void UpgradeNode(JObject node)
    {
        CheckKeys(node, _nodeKeys);
        RemoveEmptyList(node, "parameter_overrides", "Select what each resource should run with in the new plan.");
        RemoveUnset(node, "preset_id", "Copy this preset's values into the new plan first.");
        RemoveUnset(node, "resource_version", "The new plan cannot pin this resource version.");
        if (node["source"] is JObject source)
        {
            CheckKeys(source, _sourceKeys);
            RemoveUnset(source, "version", "The new plan cannot pin this source version.");
        }
        if (node["policy"] is JObject policy) CheckKeys(policy, _policyKeys);

        if (node["task_type"] is { Type: JTokenType.String } kind)
        {
            var type = kind.Value<string>();
            if (type == "csharp")
                throw Unsupported(kind.Path, "The sample C# executor is no longer available.");
            if (node["parameters"] is JObject parameters)
                UpgradeSettings(node, type, parameters);
        }
        if (node["children"] is JArray children)
            foreach (var child in children.OfType<JObject>()) UpgradeNode(child);
    }

    /// <summary>Move execution settings only where the old executor interpreted them.</summary>
    private static void UpgradeSettings(JObject node, string? type, JObject parameters)
    {
        var settings = new JObject();
        switch (type)
        {
            case "shell":
                UpgradeShell(parameters, settings);
                break;
            case "pathing":
            case "javascript":
                UpgradeHost(parameters, settings, type == "pathing");
                break;
        }

        if (settings.HasValues) node.Add("settings", settings);
    }

    /// <summary>Preserve the effective timeout and output behavior of the old shell runner.</summary>
    private static void UpgradeShell(JObject parameters, JObject settings)
    {
        var flag = parameters.Property("shell_config_enabled");
        if (flag is not null && flag.Value.Type != JTokenType.Boolean)
            throw Unsupported(flag.Path, "Expected a switch.");
        if (flag?.Value.Value<bool>() == true)
        {
            // With custom settings enabled, these two defaults differ from version 6.
            parameters["shell_timeout_seconds"] ??= 60;
            parameters["shell_output"] ??= true;
            MoveSettings(parameters, settings, [PuloniaSettingCatalog.ShellCategory]);
        }
        else
        {
            // This task ignored these fields. An empty settings block reproduces that behavior.
            // Leave a file with customized, inactive values for its owner to import explicitly.
            RemoveDefault(parameters, "shell_disabled", false);
            RemoveDefault(parameters, "shell_timeout_seconds", 60);
            RemoveDefault(parameters, "shell_no_window", true);
            RemoveDefault(parameters, "shell_output", true);
        }

        flag?.Remove();
    }

    /// <summary>Translate fixed pathing options into the settings used by the map and script executors.</summary>
    private static void UpgradeHost(JObject parameters, JObject settings, bool pathing)
    {
        // These switches were on by default. With one off, the old task could use live
        // global settings. Copying today's global values would change future executions.
        RemoveDefault(parameters, "pathing_enabled", true);
        RemoveDefault(parameters, "auto_fight_enabled", true);
        RemoveDefault(parameters, "js_script_use_enabled", true);
        RemoveDefault(parameters, "solo_task_use_fight_enabled", true);

        // These leaves have no editable equivalent in the new settings catalog.
        RemoveDefault(parameters, "auto_eat_config.Enabled", false);
        RemoveDefault(parameters, "auto_eat_config.ShowNotification", true);
        RemoveDefault(parameters, "auto_eat_config.CheckInterval", 150);
        RemoveDefault(parameters, "auto_eat_config.EatInterval", 1000);
        RemoveDefault(parameters, "auto_eat_config.TestFoodName", JValue.CreateNull());
        RemoveDefault(parameters, "auto_fight_config.TeamNames", "");
        RemoveDefault(parameters, "auto_fight_config.OnlyPickEliteDropsMode", "Closed");

        RejectNewParameter(parameters, PuloniaTaskCommonSettings.PartySourceParameter);
        RejectNewParameter(parameters, PuloniaTaskCommonSettings.PartyTeamIdParameter);
        MoveSettings(parameters, settings, PuloniaSettingCatalog.HostCategories);
        foreach (var key in new[] { "auto_eat_config", "auto_fight_config" })
        {
            if (parameters.Property(key) is not { } field) continue;
            if (field.Value is not JObject config || config.HasValues)
                throw Unsupported(field.Path, "Review the remaining host settings before importing.");
            field.Remove();
        }

        if (!pathing) return;
        RejectNewParameter(parameters, "route_cd");
        if (parameters.Property("collection_cd") is { } cooldown)
        {
            settings.Add(PuloniaSettingCatalog.RouteCooldownKey, cooldown.Value.DeepClone());
            cooldown.Remove();
        }
    }

    /// <summary>A parameter newly reserved by the executor was script data in version 2.</summary>
    private static void RejectNewParameter(JObject parameters, string key)
    {
        if (parameters.Property(key) is { } field)
            throw Unsupported(field.Path, "This script parameter now controls the executor.");
    }

    /// <summary>Use the new executor's own bindings as the destination for each value.</summary>
    private static void MoveSettings(JObject parameters, JObject settings, string[] categories)
    {
        foreach (var (key, path) in PuloniaSettingCatalog.CreateBindings(categories))
        {
            if (FindProperty(parameters, path) is not { } field) continue;
            settings.Add(key, field.Value.DeepClone());
            field.Remove();
        }
    }

    /// <summary>Only an unchanged default can be omitted from the new document.</summary>
    private static void RemoveDefault(JObject parameters, string path, JToken expected)
    {
        if (FindProperty(parameters, path) is not { } field) return;
        if (!JToken.DeepEquals(field.Value, expected))
            throw Unsupported(field.Path, "The new executor cannot preserve this choice automatically.");
        field.Remove();
    }

    /// <summary>Follow catalog paths through objects without searching arbitrary script content.</summary>
    private static JProperty? FindProperty(JObject obj, string path)
    {
        var names = path.Split('.');
        foreach (var name in names[..^1])
        {
            if (obj[name] is not JObject child) return null;
            obj = child;
        }

        return obj.Property(names[^1]);
    }
}
