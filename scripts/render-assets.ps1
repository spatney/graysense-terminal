<#
.SYNOPSIS
    Render Graysense's desktop icons, favicon, logos and installer splash from public\graysense.svg.

.DESCRIPTION
    Run `pwsh scripts\render-assets.ps1` on Windows after npm install. The UI uses the SVG's
    mark group directly; the full image has a Graphite background for light and dark desktops.
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$assets = Join-Path $root 'assets'
$public = Join-Path $root 'public'
$icons = Join-Path $root 'src-tauri\icons'
$source = Join-Path $public 'graysense.svg'
$tauri = Join-Path $root 'node_modules\.bin\tauri.cmd'
$sizes = 16, 20, 24, 32, 40, 48, 64, 96, 128, 256
$logoSize = 104

# Rasterize each size directly from the paths, including Windows' intermediate DPI sizes.
$png = @{}
$temp = [IO.Directory]::CreateTempSubdirectory('graysense-icons-')
try {
    $allSizes = $sizes + (192, 512, 1024, $logoSize)
    $options = foreach ($size in $allSizes) { '--png'; $size }
    & $tauri icon $source --output $temp.FullName @options
    if ($LASTEXITCODE) { throw 'Tauri icon rendering failed.' }
    foreach ($size in $allSizes) {
        $png[$size] = [IO.File]::ReadAllBytes((Join-Path $temp.FullName "${size}x${size}.png"))
    }
} finally {
    $temp.Delete($true)
}

foreach ($dir in $assets, $public) {
    [IO.File]::WriteAllBytes((Join-Path $dir 'logo.png'), $png[1024])
    foreach ($size in 64, 128) {
        [IO.File]::WriteAllBytes((Join-Path $dir "logo-$size.png"), $png[$size])
    }
}
foreach ($size in 192, 512) {
    [IO.File]::WriteAllBytes((Join-Path $public "logo-$size.png"), $png[$size])
}
foreach ($size in 32, 64, 128) {
    [IO.File]::WriteAllBytes((Join-Path $icons "${size}x${size}.png"), $png[$size])
}
[IO.File]::WriteAllBytes((Join-Path $icons '128x128@2x.png'), $png[256])
[IO.File]::WriteAllBytes((Join-Path $icons 'icon.png'), $png[512])

# ICO: one directory followed by the PNG frames. Zero denotes a 256px dimension.
$ms = [IO.MemoryStream]::new()
$bw = [IO.BinaryWriter]::new($ms)
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
foreach ($size in $sizes) {
    $dim = [byte]($size % 256)
    $bw.Write($dim); $bw.Write($dim); $bw.Write([uint16]0)
    $bw.Write([uint16]1); $bw.Write([uint16]32)
    $bw.Write([uint32]$png[$size].Length); $bw.Write([uint32]$offset)
    $offset += $png[$size].Length
}
foreach ($size in $sizes) { $bw.Write($png[$size]) }
$bw.Dispose()
$ico = $ms.ToArray()
[IO.File]::WriteAllBytes((Join-Path $assets 'graysense.ico'), $ico)
[IO.File]::WriteAllBytes((Join-Path $public 'favicon.ico'), $ico)
[IO.File]::WriteAllBytes((Join-Path $icons 'icon.ico'), $ico)

# ICNS: standard and retina PNG chunks with big-endian lengths, in a stable order.
$frames = [ordered]@{
    icp4 = 16; icp5 = 32; icp6 = 64; ic07 = 128; ic08 = 256; ic09 = 512; ic10 = 1024
    ic11 = 32; ic12 = 64; ic13 = 256; ic14 = 512
}
$ms = [IO.MemoryStream]::new()
$bw = [IO.BinaryWriter]::new($ms)
$bw.Write([char[]]'icns'); $bw.Write([int]0)
foreach ($frame in $frames.GetEnumerator()) {
    $image = $png[$frame.Value]
    $bw.Write([char[]]$frame.Key)
    $bw.Write([Net.IPAddress]::HostToNetworkOrder(8 + $image.Length))
    $bw.Write($image)
}
$ms.Position = 4
$bw.Write([Net.IPAddress]::HostToNetworkOrder([int]$ms.Length))
$bw.Dispose()
[IO.File]::WriteAllBytes((Join-Path $icons 'icon.icns'), $ms.ToArray())

# Velopack draws its progress bar along the bottom edge, so that strip stays empty.
$svg = ([xml](Get-Content -LiteralPath $source -Raw)).svg
$W = 560; $H = 320
$splash = New-Object System.Drawing.Bitmap $W, $H
$g = [System.Drawing.Graphics]::FromImage($splash)
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.ColorTranslator]::FromHtml($svg.rect.fill))

$top = 50
$stream = [IO.MemoryStream]::new($png[$logoSize])
$logo = [System.Drawing.Image]::FromStream($stream)
$g.DrawImageUnscaled($logo, ($W - $logoSize) / 2, $top)
$logo.Dispose()
$stream.Dispose()

$families = (New-Object System.Drawing.Text.InstalledFontCollection).Families.Name
$semibold = @('Segoe UI Variable Display Semib', 'Segoe UI Semibold', 'Segoe UI') | Where-Object { $families -contains $_ } | Select-Object -First 1
$regular = @('Segoe UI Variable Text', 'Segoe UI') | Where-Object { $families -contains $_ } | Select-Object -First 1
$center = New-Object System.Drawing.StringFormat
$center.Alignment = [System.Drawing.StringAlignment]::Center
$title = New-Object System.Drawing.Font $semibold, 26, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$sub = New-Object System.Drawing.Font $regular, 13.5, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$foreground = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml($svg.color))
$secondary = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#bcbec9'))
$g.DrawString('Graysense', $title, $foreground, (New-Object System.Drawing.RectangleF 0, ($top + $logoSize + 18), $W, 40), $center)
$g.DrawString('A workbench for Copilot agents', $sub, $secondary, (New-Object System.Drawing.RectangleF 0, ($top + $logoSize + 58), $W, 24), $center)
$foreground.Dispose(); $secondary.Dispose()
$title.Dispose(); $sub.Dispose(); $center.Dispose()
$g.Dispose()
$splash.Save((Join-Path $assets 'installer-splash.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$splash.Dispose()
