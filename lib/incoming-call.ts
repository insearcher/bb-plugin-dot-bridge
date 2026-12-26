import { fileURLToPath } from "node:url";
import { windowsScript } from "./windows-script.ts";

const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
  xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" Title="Dot · BB"
  Width="404" Height="430" WindowStyle="None" ResizeMode="NoResize" ShowInTaskbar="False"
  ShowActivated="False" Topmost="True" AllowsTransparency="True" Background="Transparent"
  Foreground="White" FontFamily="Segoe UI" UseLayoutRounding="True">
  <Border Name="Card" Margin="14" CornerRadius="26" BorderThickness="1" BorderBrush="#42505C" TextElement.Foreground="White" TextElement.FontFamily="Segoe UI">
  <Border.Resources>
    <Style TargetType="Button">
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border Name="Surface" Background="{TemplateBinding Background}" CornerRadius="40">
              <ContentPresenter VerticalAlignment="Center" HorizontalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Surface" Property="Opacity" Value="0.84"/></Trigger>
              <Trigger Property="IsPressed" Value="True"><Setter TargetName="Surface" Property="Opacity" Value="0.65"/></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="Surface" Property="BorderBrush" Value="White"/><Setter TargetName="Surface" Property="BorderThickness" Value="2"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Border.Resources>
    <Border.Effect><DropShadowEffect BlurRadius="16" ShadowDepth="3" Opacity="0.4"/></Border.Effect>
    <Border.Background>
      <RadialGradientBrush Center="0.5,0.2" GradientOrigin="0.5,0.24" RadiusX="0.7" RadiusY="0.7">
        <GradientStop Color="#1C3A45" Offset="0"/><GradientStop Color="#141C26" Offset="0.66"/><GradientStop Color="#111720" Offset="1"/>
      </RadialGradientBrush>
    </Border.Background>
    <Grid>
      <StackPanel Orientation="Horizontal" HorizontalAlignment="Left" VerticalAlignment="Top" Margin="20,18,0,0">
        <Ellipse Width="6" Height="6" Fill="#78E4CA"/>
        <TextBlock Name="Reference" Foreground="#BBCCD4" FontSize="11" FontWeight="SemiBold" Margin="8,0,0,0"/>
      </StackPanel>
      <Button Name="Close" Width="26" Height="26" Margin="0,12,14,0" HorizontalAlignment="Right" VerticalAlignment="Top" Background="#16FFFFFF" ToolTip="Закрыть" AutomationProperties.Name="Закрыть">
        <Path Data="M0,0 L9,9 M9,0 L0,9" Stroke="#CFD9DE" StrokeThickness="1.5" StrokeStartLineCap="Round" StrokeEndLineCap="Round"/>
      </Button>
      <Grid Width="126" Height="126" VerticalAlignment="Top" Margin="0,26,0,0">
        <Ellipse Name="Ripple" Stroke="#56D5C9" StrokeThickness="1" Opacity="0.24" RenderTransformOrigin="0.5,0.5">
          <Ellipse.RenderTransform><ScaleTransform ScaleX="1" ScaleY="1"/></Ellipse.RenderTransform>
        </Ellipse>
        <Ellipse Margin="11" Stroke="#456FE6DB" Fill="#0A9FE7F6"/>
        <Ellipse Margin="22">
          <Ellipse.Fill>
            <RadialGradientBrush GradientOrigin="0.24,0.12" Center="0.34,0.28" RadiusX="0.83" RadiusY="0.84">
              <GradientStop Color="#C0FFF1" Offset="0"/><GradientStop Color="#60E4D2" Offset="0.44"/>
              <GradientStop Color="#4DB4E6" Offset="0.76"/><GradientStop Color="#8177DF" Offset="1"/>
            </RadialGradientBrush>
          </Ellipse.Fill>
        </Ellipse>
        <Path Stroke="#103340" StrokeThickness="4.3" StrokeStartLineCap="Round" StrokeEndLineCap="Round" HorizontalAlignment="Center" VerticalAlignment="Center" Data="M2,13 V19 M10,7 V25 M18,1 V31 M26,9 V23 M34,12 V20"/>
      </Grid>
      <TextBlock Text="Dot" VerticalAlignment="Top" Margin="0,151,0,0" HorizontalAlignment="Center" FontWeight="SemiBold" FontSize="29"/>
      <TextBlock Text="Звонок по треду" VerticalAlignment="Top" Margin="0,192,0,0" HorizontalAlignment="Center" Foreground="#83E3D3" FontSize="14"/>
      <Grid Margin="22,218,22,0" Height="50" VerticalAlignment="Top">
        <TextBlock Name="Thread" TextTrimming="CharacterEllipsis" TextWrapping="Wrap" TextAlignment="Center" LineHeight="24" LineStackingStrategy="BlockLineHeight" MaxHeight="48" VerticalAlignment="Center" Foreground="#F3F8FC" FontWeight="SemiBold" FontSize="18"/>
      </Grid>
      <UniformGrid Rows="1" Columns="2" Margin="54,288,54,0" VerticalAlignment="Top">
        <StackPanel HorizontalAlignment="Center">
          <Button Name="Decline" AutomationProperties.Name="Отклонить" Background="#EB5063" Width="56" Height="56">
            <Path Fill="White" Width="26" Height="12" Stretch="Fill" Data="M0,8 Q2,1 13,1 Q24,1 26,8 L25,10 Q24,11 19,10 L18,6 Q13,4 8,6 L7,10 Q2,11 1,10 Z"/>
          </Button>
          <TextBlock Text="Отклонить" FontSize="12" Margin="0,7,0,0" HorizontalAlignment="Center" Foreground="#D7DFE7"/>
        </StackPanel>
        <StackPanel HorizontalAlignment="Center">
          <Button Name="Accept" AutomationProperties.Name="Ответить" Background="#22BD86" Width="56" Height="56">
            <Path Fill="White" Width="23" Height="23" Stretch="Fill" Data="M5,1 L8,1 Q9,1 9,3 L10,7 Q10,8 8,10 Q10,15 15,17 L18,15 L23,16 Q24,16 24,18 L24,21 Q24,24 21,24 C11,24 1,14 1,4 Q1,1 5,1 Z"/>
          </Button>
          <TextBlock Text="Ответить" FontSize="12" Margin="0,7,0,0" HorizontalAlignment="Center" Foreground="#D7DFE7"/>
        </StackPanel>
      </UniformGrid>
    </Grid>
  </Border>
</Window>
'@
$window = [Windows.Markup.XamlReader]::Parse($xaml)
$window.FindName('Reference').Text = $env:DOT_BRIDGE_REFERENCE
$window.FindName('Thread').Text = $env:DOT_BRIDGE_THREAD
$window.FindName('Thread').ToolTip = $env:DOT_BRIDGE_THREAD
$window.Left = ([Windows.SystemParameters]::PrimaryScreenWidth - $window.Width) / 2
$window.Top = ([Windows.SystemParameters]::PrimaryScreenHeight - $window.Height) / 2
$window.Tag = 'declined'
$window.FindName('Close').Add_Click({ $window.Close() })
$window.FindName('Decline').Add_Click({ $window.Close() })
$window.Add_PreviewKeyDown({ if ($_.Key -eq 'Escape') { $window.Close() } })
$watch = [Diagnostics.Stopwatch]::StartNew()
$window.FindName('Accept').Add_Click({
  if ($watch.Elapsed.TotalSeconds -lt 30) { $window.Tag = 'accepted' }
  $window.Close()
})
$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromMilliseconds(250)
$timer.Add_Tick({ if ($watch.Elapsed.TotalSeconds -ge 30) { $window.Close() } })
if ([Windows.SystemParameters]::ClientAreaAnimation) {
  $ripple = $window.FindName('Ripple')
  $pulse = [Windows.Media.Animation.DoubleAnimation]::new(0.76,1,[TimeSpan]::FromSeconds(1.9))
  $pulse.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
  $ripple.RenderTransform.BeginAnimation([Windows.Media.ScaleTransform]::ScaleXProperty,$pulse)
  $ripple.RenderTransform.BeginAnimation([Windows.Media.ScaleTransform]::ScaleYProperty,$pulse)
  $pulse.From = 0.48
  $pulse.To = 0
  $ripple.BeginAnimation([Windows.UIElement]::OpacityProperty,$pulse)
}
$player = [System.Media.SoundPlayer]::new($env:DOT_BRIDGE_RING)
$window.Add_ContentRendered({
  try {
    $player.Load()
    $player.PlayLooping()
  } catch {
    [System.Media.SystemSounds]::Exclamation.Play()
  }
})
$timer.Start()
try {
  [void]$window.ShowDialog()
} finally {
  $timer.Stop()
  $player.Stop()
  $player.Dispose()
}
return $window.Tag
`;

export async function incomingCall(
  title: string,
  signal: AbortSignal,
  threadId?: string,
) {
  if (process.platform !== "win32") return false;
  const result = await windowsScript(script, signal, 36_000, {
    DOT_BRIDGE_REFERENCE: threadId ? "BB  /  " + threadId : "BB  /  DOT BRIDGE",
    DOT_BRIDGE_RING: fileURLToPath(
      new URL("../assets/dot-ring.wav", import.meta.url),
    ),
    DOT_BRIDGE_THREAD: title
      .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
      .slice(0, 160),
  });
  return result === "accepted";
}
