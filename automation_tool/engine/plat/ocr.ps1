param(
    [Parameter(Mandatory = $true)][string]$PdfPath,
    [Parameter(Mandatory = $true)][string]$PreviewPrefix
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null = [Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapEncoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$methods = [System.WindowsRuntimeSystemExtensions].GetMethods()
$generic = ($methods | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
    $_.GetParameters().Length -eq 1 -and $_.GetGenericArguments().Length -eq 1
})[0]
$plain = ($methods | Where-Object {
    $_.Name -eq 'AsTask' -and -not $_.IsGenericMethodDefinition -and $_.GetParameters().Length -eq 1
})[0]

function Wait-WinRT($Operation, $ResultType) {
    $task = $generic.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    $task.GetAwaiter().GetResult()
}

$file = Wait-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($PdfPath)) ([Windows.Storage.StorageFile])
$pdf = Wait-WinRT ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $ocr) { throw 'Enable a Windows OCR language before reading scanned plats.' }

$pages = @(
    for ($i = 0; $i -lt $pdf.PageCount; $i++) {
        $page = $pdf.GetPage($i)
        $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
        $options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
        $limit = [math]::Min([Windows.Media.Ocr.OcrEngine]::MaxImageDimension / 2, 4600)
        $scale = $limit / [math]::Max($page.Size.Width, $page.Size.Height)
        $options.DestinationWidth = [uint32]($scale * $page.Size.Width)
        $options.DestinationHeight = [uint32]($scale * $page.Size.Height)
        $options.BitmapEncoderId = [Windows.Graphics.Imaging.BitmapEncoder]::PngEncoderId
        try {
            $action = $page.RenderToStreamAsync($stream, $options)
            $null = $plain.Invoke($null, @($action)).GetAwaiter().GetResult()
            $stream.Seek(0)
            $decoder = Wait-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $bitmap = Wait-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
            try {
                $read = Wait-WinRT ($ocr.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
                $stream.Seek(0)
                $inputStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
                $output = [System.IO.File]::Create("$PreviewPrefix-$($i + 1).png")
                try { $inputStream.CopyTo($output) } finally { $output.Dispose() }
                @{
                    page = $i + 1
                    width = $decoder.PixelWidth
                    height = $decoder.PixelHeight
                    lines = @(
                        foreach ($line in $read.Lines) {
                            @{
                                text = $line.Text
                                words = @(
                                    foreach ($word in $line.Words) {
                                        $box = $word.BoundingRect
                                        @{text = $word.Text; box = @($box.X, $box.Y, $box.Width, $box.Height)}
                                    }
                                )
                            }
                        }
                    )
                }
            } finally { $bitmap.Dispose() }
        } finally {
            $stream.Dispose()
            $page.Dispose()
        }
    }
)
ConvertTo-Json -InputObject $pages -Depth 10 -Compress
