param([Parameter(Mandatory = $true)][string]$Out)

$ErrorActionPreference = 'Stop'
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$resources = @('PresentationFramework','PresentationCore','WindowsBase') | ForEach-Object {
    "/reference:$framework\WPF\$_.dll"
}
$art = Join-Path $Out 'agenda.ico'
$exe = Join-Path $Out 'Schedule.exe'

function New-CalendarIcon([string]$File)
{
    $image = New-Object Drawing.Bitmap 64,64
    $surface = [Drawing.Graphics]::FromImage($image)
    $blue = New-Object Drawing.SolidBrush ([Drawing.ColorTranslator]::FromHtml('#2258CB'))
    $ink = New-Object Drawing.Pen ([Drawing.ColorTranslator]::FromHtml('#087350')),6
    $png = New-Object IO.MemoryStream
    $writer = New-Object IO.BinaryWriter ([IO.File]::Open($File, [IO.FileMode]::CreateNew))

    try
    {
        $surface.SmoothingMode = 'AntiAlias'
        $surface.FillRectangle($blue, 2, 6, 60, 56)
        $surface.FillRectangle([Drawing.Brushes]::White, 7, 20, 50, 37)
        $surface.FillRectangle($blue, 13, 0, 7, 12)
        $surface.FillRectangle($blue, 44, 0, 7, 12)
        $surface.DrawLines($ink, [Drawing.Point[]]@(
            [Drawing.Point]::new(18,37), [Drawing.Point]::new(28,46), [Drawing.Point]::new(46,29)
        ))
        $image.Save($png, [Drawing.Imaging.ImageFormat]::Png)
        $writer.Write([byte[]](0,0,1,0,1,0,64,64,0,0,1,0,32,0))
        $writer.Write([int]$png.Length)
        $writer.Write([int]22)
        $writer.Write($png.ToArray())
    }
    finally
    {
        $writer.Dispose()
        $png.Dispose()
        $surface.Dispose()
        $image.Dispose()
        $blue.Dispose()
        $ink.Dispose()
    }
}

Add-Type -AssemblyName System.Drawing
New-CalendarIcon $art
& "$framework\csc.exe" /nologo /target:winexe /platform:anycpu /optimize+ /codepage:65001 /warnaserror+ `
    /reference:System.Drawing.dll /reference:System.Windows.Forms.dll /reference:System.Xaml.dll `
    /reference:System.Web.Extensions.dll @resources "/resource:$PSScriptRoot\Agenda.xaml,Agenda.xaml" `
    /reference:Microsoft.CSharp.dll `
    "/win32icon:$art" "/out:$exe" "$PSScriptRoot\TraySession.cs" "$PSScriptRoot\Program.cs" "$PSScriptRoot\Reader.cs"
if ($LASTEXITCODE -ne 0)
{
    throw 'Windows build failed'
}
