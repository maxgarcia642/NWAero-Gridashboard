# Cuts the app icons and the link-preview picture out of the NWAero logo.
#
# The logo's lower third shows sample readings and an older tagline, so only the
# emblem and the name are used. Run it again whenever the logo changes:
#
#   powershell -File scripts/build-brand-images.ps1 -Logo "C:\path\to\NWAero Logo.JPG"
#
# Windows only, because it draws with System.Drawing.

param([Parameter(Mandatory = $true)][string]$Logo)

Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot '..\public'
New-Item -ItemType Directory -Force (Join-Path $out 'icons') | Out-Null

$source = [System.Drawing.Bitmap]::FromFile((Resolve-Path $Logo))
$scale = $source.Width / 1408.0   # the measures below were taken on a 1408 px logo
$background = $source.GetPixel(8, 8)
$clear = [System.Drawing.Color]::FromArgb(0, $background)

function New-Picture([int]$width, [int]$height) {
  $bitmap = New-Object System.Drawing.Bitmap($width, $height)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $graphics.Clear($background)
  return @{ Bitmap = $bitmap; Graphics = $graphics }
}

# Lets one edge of a pasted piece melt into the background, so no cut line shows.
function Add-Fade($graphics, [System.Drawing.RectangleF]$box, [single]$angle) {
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($box, $clear, $background, $angle)
  $graphics.FillRectangle($brush, $box)
  $brush.Dispose()
}

function Add-Piece($graphics, [single[]]$from, [System.Drawing.RectangleF]$to, [single]$fade, [bool]$bottom) {
  $crop = New-Object System.Drawing.RectangleF(($from[0] * $scale), ($from[1] * $scale), ($from[2] * $scale), ($from[3] * $scale))
  $graphics.DrawImage($source, $to, $crop, [System.Drawing.GraphicsUnit]::Pixel)
  $edge = $to.Width * $fade
  Add-Fade $graphics (New-Object System.Drawing.RectangleF(($to.X - 1), $to.Y, ($edge + 1), $to.Height)) 180
  Add-Fade $graphics (New-Object System.Drawing.RectangleF(($to.Right - $edge), $to.Y, ($edge + 1), $to.Height)) 0
  if ($bottom) {
    Add-Fade $graphics (New-Object System.Drawing.RectangleF($to.X, ($to.Bottom - $edge), $to.Width, ($edge + 1))) 90
  }
}

# The emblem alone: the radar circle, the plane and the mountains in front of it.
$emblem = [single[]](324, 34, 760, 630)
foreach ($icon in @(@{ Name = 'icon-512.png'; Size = 512 }, @{ Name = 'icon-192.png'; Size = 192 }, @{ Name = 'apple-touch-icon.png'; Size = 180 })) {
  $size = $icon.Size
  $picture = New-Picture $size $size
  # Phones cut icons into circles and rounded squares, so the emblem keeps clear of the edges.
  $width = $size * 0.8
  $height = $width * $emblem[3] / $emblem[2]
  $box = New-Object System.Drawing.RectangleF((($size - $width) / 2), (($size - $height) / 2), $width, $height)
  Add-Piece $picture.Graphics $emblem $box 0.1 $true
  $picture.Bitmap.Save((Join-Path $out "icons\$($icon.Name)"), [System.Drawing.Imaging.ImageFormat]::Png)
  $picture.Graphics.Dispose(); $picture.Bitmap.Dispose()
}

# The picture that chat apps and social sites show next to a link: emblem and name.
$card = New-Picture 1200 630
$piece = [single[]](20, 20, 1368, 872)
$cardWidth = 630 * $piece[2] / $piece[3]
Add-Piece $card.Graphics $piece (New-Object System.Drawing.RectangleF(((1200 - $cardWidth) / 2), 0, $cardWidth, 630)) 0.05 $false
$jpeg = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$quality = New-Object System.Drawing.Imaging.EncoderParameters(1)
$quality.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]86)
$card.Bitmap.Save((Join-Path $out 'social.jpg'), $jpeg, $quality)
$card.Graphics.Dispose(); $card.Bitmap.Dispose()
$source.Dispose()

Get-ChildItem (Join-Path $out 'icons'), (Join-Path $out 'social.jpg') | ForEach-Object { '{0}  {1:N0} bytes' -f $_.Name, $_.Length }
