"""Exercise the merged catalog scanner on representative English UI labels.

Pass the built I18nSync DLL to run this test. It only writes catalogs in a
temporary directory and does not restore, build, or open BetterGI.
"""
import argparse
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory


def check(dotnet: str, scanner: Path, root: Path) -> None:
    sources = {
        "BetterGenshinImpact.csproj": "<Project />",
        "Window.xaml": r"""<Panel xmlns:i18n="urn:test">
            <Run Text="{i18n:T ' joined '}" />
            <Button Content="{i18n:T '{}Export {0} to C:\\Data'}" />
            <Run Text="{i18n:T Open &amp; close }" />
        </Panel>""",
        "Window.cs": r'''namespace Example;
        class Window
        {
            static string T(string label) => I18nService.Instance.Translate(label);
            static string F(string label, object arg) => string.Format(T(label), arg);

            void Populate(bool ready)
            {
                T(ready ? "Ready" : "Waiting");
                F("Lap \"{0}\"\nfinished", 3);
                I18nService.Instance
                    .Translate("Open\nfile");
                // I18nService.Instance.Translate("Comment");
                var key = new KeyBindingSettingModel("Park at gate");
                var caption = I18nService.MarkKey("Caption translated on display");
                var other = Route.MarkKey("Waypoint");
                var hotkey = new HotKeySettingModel(@"Path C:\Map");
                var status = new StatusItem("""Driver "ready".""");
            }
        }''',
        "Extra.cs": '''using static BetterGenshinImpact.ViewModel.Pages.Plugins.PluginText;
        class Extra { string Label => Format("Plugin {0}", 3); }''',
        "Other.cs": '''class Other {
            static string T(string name) => name;
            string Label => T("Not translated");
        }''',
        "User/I18n/en.json": '{"Ready": "already translated"}',
    }

    expected = {
        "Caption translated on display",
        " joined ", r"Export {0} to C:\Data", "Open & close",
        "Ready", "Waiting", 'Lap "{0}"\nfinished', "Open\nfile",
        "Park at gate", r"Path C:\Map", 'Driver "ready".', "Plugin {0}",
    }

    for name, text in sources.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    command = [dotnet, str(scanner), "--project", str(root)]
    subprocess.run(command, cwd=root, check=True)
    catalog = root / "User/I18n/en.json"
    original = catalog.read_bytes()
    result = json.loads(original)
    if set(result) != expected:
        raise AssertionError({"missing": expected - set(result), "unexpected": set(result) - expected})
    if result["Ready"] != "already translated":
        raise AssertionError("An existing translation was lost.")

    subprocess.run(command, cwd=root, check=True)
    if catalog.read_bytes() != original:
        raise AssertionError("A second sync modified the catalog.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scanner", type=Path, help="Path to the built I18nSync DLL")
    parser.add_argument("--dotnet", default="dotnet", help="Executable name or absolute path")
    args = parser.parse_args()
    executable = args.scanner.resolve(strict=True)
    with TemporaryDirectory() as directory:
        check(args.dotnet, executable, Path(directory))
