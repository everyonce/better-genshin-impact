using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace BetterGenshinImpact.I18nSync;

internal sealed record I18nScanResult(IReadOnlyList<string> Keys, int XamlFileCount, int CodeFileCount);

internal static partial class I18nScanner
{
    // XAML 的单引号用于包裹含逗号、等号或占位符的参数，不属于运行时的键。
    [GeneratedRegex(@"\{i18n:T\s+(?:'(?:\{\})?(?<key>[^']+)'|(?<key>[^{}]+?)\s*\})", RegexOptions.CultureInvariant)]
    private static partial Regex I18nKeyRegex();

    public static I18nScanResult Scan(string projectDirectory)
    {
        var keys = new List<string>();
        var knownKeys = new HashSet<string>(StringComparer.Ordinal);
        var xamlFileCount = 0;
        var codeFileCount = 0;

        foreach (var filePath in Directory
                     .EnumerateFiles(projectDirectory, "*.xaml", SearchOption.AllDirectories)
                     .Where(path => !IsBuildOutput(projectDirectory, path))
                     .OrderBy(path => path, StringComparer.OrdinalIgnoreCase))
        {
            xamlFileCount++;
            XDocument document;
            try
            {
                document = XDocument.Load(filePath, LoadOptions.PreserveWhitespace | LoadOptions.SetLineInfo);
            }
            catch (Exception exception)
            {
                throw new InvalidDataException($"解析 XAML 失败：{filePath}", exception);
            }

            foreach (var attribute in document.Descendants().Attributes())
            {
                AddMatches(I18nKeyRegex().Matches(attribute.Value), keys, knownKeys);
            }
        }

        foreach (var filePath in Directory
                     .EnumerateFiles(projectDirectory, "*.cs", SearchOption.AllDirectories)
                     .Where(path => !IsBuildOutput(projectDirectory, path))
                     .OrderBy(path => path, StringComparer.OrdinalIgnoreCase))
        {
            codeFileCount++;
            // Parse C# instead of stripping comments with regex (which corrupts URLs,
            // quoted strings and interpolated message templates).
            var root = CSharpSyntaxTree.ParseText(File.ReadAllText(filePath)).GetRoot();
            var shortNames = UsesTranslationHelpers(root);
            foreach (var node in root.DescendantNodes())
            {
                var argument = node switch
                {
                    InvocationExpressionSyntax call when IsTranslation(call.Expression, shortNames)
                        => call.ArgumentList.Arguments.FirstOrDefault()?.Expression,
                    ObjectCreationExpressionSyntax creation when ConstructorHasLabel(creation.Type)
                        => creation.ArgumentList?.Arguments.FirstOrDefault()?.Expression,
                    _ => null
                };
                if (argument is null) continue;

                // Include both arms of a conditional label. ValueText gives
                // the dictionary key after the compiler decodes escapes.
                foreach (var literal in argument.DescendantNodesAndSelf().OfType<LiteralExpressionSyntax>())
                {
                    if (!literal.IsKind(SyntaxKind.StringLiteralExpression)) continue;
                    var key = literal.Token.ValueText;
                    if (key.Length > 0 && knownKeys.Add(key)) keys.Add(key);
                }
            }
        }

        return new I18nScanResult(keys, xamlFileCount, codeFileCount);
    }

    /// <summary>Read the label parameter of an explicit model constructor.</summary>
    private static bool ConstructorHasLabel(TypeSyntax type)
    {
        var name = type is QualifiedNameSyntax qualified ? qualified.Right : type as SimpleNameSyntax;
        return name?.Identifier.ValueText is "HotKeySettingModel" or "KeyBindingSettingModel" or "StatusItem";
    }

    /// <summary>Recognize the service call even when its member access spans several lines.</summary>
    private static bool IsTranslation(ExpressionSyntax expression, bool shortNames)
    {
        if (expression is MemberAccessExpressionSyntax call)
        {
            var service = call switch
            {
                { Name.Identifier.ValueText: "MarkKey" } => call.Expression,
                { Name.Identifier.ValueText: "Translate",
                  Expression: MemberAccessExpressionSyntax { Name.Identifier.ValueText: "Instance" } instance }
                    => instance.Expression,
                _ => null
            };
            return service is IdentifierNameSyntax { Identifier.ValueText: "I18nService" }
                or MemberAccessExpressionSyntax { Name.Identifier.ValueText: "I18nService" };
        }

        return shortNames && expression is IdentifierNameSyntax { Identifier.ValueText: "T" or "F" or "Format" };
    }

    // 文案较多的类用 T 简写翻译，插件页通过静态导入共享 T、F。
    /// <summary>Check that an unqualified T or Format can refer to this project's translation helpers.</summary>
    private static bool UsesTranslationHelpers(SyntaxNode root)
    {
        foreach (var node in root.DescendantNodes(descendIntoChildren: n =>
                     n is CompilationUnitSyntax or BaseNamespaceDeclarationSyntax or TypeDeclarationSyntax))
        {
            if (node is UsingDirectiveSyntax directive && directive.StaticKeyword.IsKind(SyntaxKind.StaticKeyword)
                && directive.Name?.ToString() == "BetterGenshinImpact.ViewModel.Pages.Plugins.PluginText")
                return true;

            if (node is MethodDeclarationSyntax { Identifier.ValueText: "T" } method
                && method.Modifiers.Any(token => token.IsKind(SyntaxKind.StaticKeyword))
                && method.DescendantNodes().OfType<InvocationExpressionSyntax>()
                    .Any(call => IsTranslation(call.Expression, shortNames: false)))
                return true;
        }
        return false;
    }

    /// <summary>Keep significant spaces inside quoted XAML keys.</summary>
    private static void AddMatches(MatchCollection matches, ICollection<string> keys, ISet<string> knownKeys)
    {
        foreach (Match match in matches)
        {
            var key = match.Groups["key"].Value;
            // 保留引号内的首尾空格（例如 Run 片段），还原标记扩展转义的路径分隔符。
            key = key.Replace(@"\\", @"\");
            if (key.Length > 0 && knownKeys.Add(key)) keys.Add(key);
        }
    }

    private static bool IsBuildOutput(string projectDirectory, string filePath)
    {
        var relativePath = Path.GetRelativePath(projectDirectory, filePath);
        return relativePath
            .Split([Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar], StringSplitOptions.RemoveEmptyEntries)
            .Any(segment => segment.Equals("bin", StringComparison.OrdinalIgnoreCase)
                            || segment.Equals("obj", StringComparison.OrdinalIgnoreCase));
    }
}
