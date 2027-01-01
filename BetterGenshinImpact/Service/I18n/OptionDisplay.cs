using System.Collections.Generic;
using System.Linq;
using System;
using System.ComponentModel;
using System.Globalization;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Markup;

namespace BetterGenshinImpact.Service.I18n;

/// <summary>
/// Translates only an option's presentation. ItemsSource and selection retain their original
/// objects, so configuration values, script names and game-recognition keys are never rewritten.
/// </summary>
public static class OptionDisplay
{
    public static readonly DependencyProperty PathProperty = DependencyProperty.RegisterAttached(
        "Path", typeof(string), typeof(OptionDisplay), new PropertyMetadata(null, OnPathChanged));

    public static string? GetPath(DependencyObject target) => (string?)target.GetValue(PathProperty);
    public static void SetPath(DependencyObject target, string value) => target.SetValue(PathProperty, value);

    private static void OnPathChanged(DependencyObject target, DependencyPropertyChangedEventArgs args)
    {
        if (target is not ComboBox comboBox || args.NewValue is not string path) return;
        var text = new FrameworkElementFactory(typeof(TextBlock));
        text.SetBinding(TextBlock.TextProperty, CreateBinding(new Binding(path)));
        comboBox.ItemTemplate = new DataTemplate { VisualTree = text };
    }

    /// <summary>Use a one-way display binding, optionally limiting translation to built-in names.</summary>
    public static MultiBinding CreateBinding(Binding valueBinding, IReadOnlyCollection<string>? translatableNames = null)
    {
        valueBinding.Mode = BindingMode.OneWay;
        var binding = new MultiBinding
        {
            Mode = BindingMode.OneWay,
            Converter = OptionTextConverter.Instance,
            ConverterParameter = translatableNames
        };
        binding.Bindings.Add(valueBinding);
        binding.Bindings.Add(new Binding(nameof(I18nService.Revision)) { Mode = BindingMode.OneWay, Source = I18nService.Instance });
        return binding;
    }

    public static string Translate(object? value)
    {
        if (value == null || value == DependencyProperty.UnsetValue) return string.Empty;
        var key = value is Enum enumeration
            ? enumeration.GetType().GetField(enumeration.ToString())?.GetCustomAttribute<DescriptionAttribute>()?.Description
                ?? enumeration.ToString()
            : value.ToString() ?? string.Empty;
        return I18nService.Instance.Translate(key);
    }
}

public sealed class OptionTextConverter : IMultiValueConverter
{
    public static OptionTextConverter Instance { get; } = new();
    public object Convert(object[] values, Type targetType, object parameter, CultureInfo culture)
    {
        var value = values.Length > 0 ? values[0] : null;
        if (value is string name && parameter is IReadOnlyCollection<string> names && !names.Contains(name, StringComparer.Ordinal))
        {
            return name;
        }

        return OptionDisplay.Translate(value);
    }

    public object[] ConvertBack(object value, Type[] targetTypes, object parameter, CultureInfo culture) =>
        Array.ConvertAll(targetTypes, _ => Binding.DoNothing);
}

/// <summary>One-way translation of a bound display value, refreshed when the UI language changes.</summary>
[MarkupExtensionReturnType(typeof(object))]
public sealed class TBExtension : MarkupExtension
{
    public TBExtension() { }
    public TBExtension(string path) => Path = path;
    [ConstructorArgument("path")]
    public string Path { get; set; } = string.Empty;
    public object TargetNullValue { get; set; } = DependencyProperty.UnsetValue;

    /// <summary>Limit translation to these names so user-defined labels remain exactly as entered.</summary>
    public IReadOnlyCollection<string>? TranslatableNames { get; set; }

    public override object ProvideValue(IServiceProvider serviceProvider) =>
        OptionDisplay.CreateBinding(new Binding(Path) { TargetNullValue = TargetNullValue }, TranslatableNames).ProvideValue(serviceProvider);
}
