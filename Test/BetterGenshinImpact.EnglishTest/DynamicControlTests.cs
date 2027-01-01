using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using BetterGenshinImpact.Pulonia.Models;
using BetterGenshinImpact.Service.GameHosting;
using BetterGenshinImpact.Service.I18n;
using BetterGenshinImpact.View.Controls;
using BetterGenshinImpact.ViewModel.Games;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

public sealed class DynamicControlTests
{
    [Fact]
    public void CascadeSelectorTranslatesPresentationAndPreservesRawSelection() => RunSta(() =>
    {
        I18nService.Instance.ChangeLanguage("en");
        var rawOptions = new Dictionary<string, List<string>>
        {
            ["启动"] = ["停止"]
        };
        var selector = new CascadeSelector { CascadeOptions = rawOptions, SelectedValue = "停止" };

        Assert.Equal("Stop", selector.SelectedDisplayValue);
        Assert.Equal("停止", selector.SelectedValue);
        Assert.Same(rawOptions, selector.CascadeOptions);
        Assert.Equal("启动", selector.FirstLevelOptions.Single());
        Assert.Equal("停止", selector.SecondLevelOptions.Single());

        var list = Assert.IsAssignableFrom<ListView>(typeof(CascadeSelector)
            .GetField("FirstLevelListView", BindingFlags.Instance | BindingFlags.NonPublic)!
            .GetValue(selector));
        list.ItemTemplate.Seal();
        var label = Assert.IsType<TextBlock>(list.ItemTemplate.LoadContent());
        label.DataContext = "启动";
        Drain();
        Assert.Equal("Start", label.Text);

        Exception? workerFailure = null;
        var worker = new Thread(() =>
        {
            try { I18nService.Instance.ChangeLanguage("zh-Hans"); }
            catch (Exception e) { workerFailure = e; }
        }) { IsBackground = true };
        worker.Start();
        Assert.True(worker.Join(TimeSpan.FromSeconds(5)));
        if (workerFailure != null) ExceptionDispatchInfo.Capture(workerFailure).Throw();
        Drain();
        Assert.Equal("停止", selector.SelectedDisplayValue);
        Assert.Equal("停止", selector.SelectedValue);
        Assert.Equal("启动", label.Text);
        I18nService.Instance.ChangeLanguage("en");
        Drain();
    });

    /// <summary>Keep local and background game actions identifiable across a language switch.</summary>
    [Fact]
    public void HomeActionsUseTheCurrentLanguageAndKeepTheirCommandIds() => RunSta(() =>
    {
        var report = new GameReport { IsRunning = true, IsWindowVisible = true };
        var local = new AccountGame("test", GamePlace.Local, report);
        var cloud = local with { Place = GamePlace.Cloud };
        var hidden = cloud with { Report = report with { IsWindowVisible = false } };

        // Exercise the same status projection the home page binds after each refresh.
        void CheckActions(string start, string stop, string close, string hide, string description, string show)
        {
            var open = Assert.Single(GameStatusView.Create(null, GamePlace.Local).Actions);
            Assert.Equal((GameActionKind.Open, start), (open.Kind, open.Text));

            var running = GameStatusView.Create(local, GamePlace.Local).Actions;
            Assert.Collection(running,
                action => Assert.Equal((GameActionKind.Detach, stop), (action.Kind, action.Text)),
                action => Assert.Equal((GameActionKind.Close, close), (action.Kind, action.Text)));

            var hideAction = GameStatusView.Create(cloud, GamePlace.Cloud).Actions[0];
            Assert.Equal((GameActionKind.Hide, hide, description),
                (hideAction.Kind, hideAction.Text, hideAction.Description));
            var showAction = GameStatusView.Create(hidden, GamePlace.Cloud).Actions[0];
            Assert.Equal((GameActionKind.Show, show), (showAction.Kind, showAction.Text));
        }

        I18nService.Instance.ChangeLanguage("en");
        CheckActions("Start", "Stop", "Close Game", "Hide Screen", "Tasks keep running", "Show Screen");

        Exception? workerFailure = null;
        var worker = new Thread(() =>
        {
            try { I18nService.Instance.ChangeLanguage("zh-Hans"); }
            catch (Exception e) { workerFailure = e; }
        }) { IsBackground = true };
        worker.Start();
        Assert.True(worker.Join(TimeSpan.FromSeconds(5)));
        if (workerFailure != null) ExceptionDispatchInfo.Capture(workerFailure).Throw();
        Drain();
        CheckActions("启动", "停止", "关闭游戏", "收起画面", "任务照常进行", "显示画面");

        I18nService.Instance.ChangeLanguage("en");
        CheckActions("Start", "Stop", "Close Game", "Hide Screen", "Tasks keep running", "Show Screen");
    });

    private static void Drain() => Dispatcher.CurrentDispatcher.Invoke(() => { }, DispatcherPriority.ApplicationIdle);

    private static void RunSta(Action action)
    {
        Exception? failure = null;
        var thread = new Thread(() =>
        {
            try { action(); }
            catch (Exception e) { failure = e; }
            finally { Dispatcher.CurrentDispatcher.InvokeShutdown(); }
        }) { IsBackground = true };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        Assert.True(thread.Join(TimeSpan.FromSeconds(20)), "Dynamic control localization test timed out.");
        if (failure != null) ExceptionDispatchInfo.Capture(failure).Throw();
    }
}
