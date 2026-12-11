# Legt eine Verknüpfung "Git Branch Viewer" auf dem Desktop an.
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$desktop = [Environment]::GetFolderPath('Desktop')
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut((Join-Path $desktop 'Git Branch Viewer.lnk'))
$lnk.TargetPath = Join-Path $dir 'node_modules\electron\dist\electron.exe'
$lnk.Arguments = '"' + $dir + '"'
$lnk.WorkingDirectory = $dir
$lnk.IconLocation = (Join-Path $dir 'node_modules\electron\dist\electron.exe') + ',0'
$lnk.Description = 'Branch-Struktur von Git-Repositories anzeigen'
$lnk.Save()
Write-Host "Verknüpfung erstellt: $desktop\Git Branch Viewer.lnk"
