# Kite Code - Automated Silent Update and Launch Script
param (
    [switch]$Fast = $false,
    [switch]$SkipIconRefresh = $false
)

Write-Host "Stopping running Kite Code instances..." -ForegroundColor Cyan
$stoppedAny = $false
Get-Process -Name "*kite-code*" -ErrorAction SilentlyContinue | ForEach-Object {
    $stoppedAny = $true
    Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
}
Get-CimInstance Win32_Process -Filter "Name like '%webview2%'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like "*dev.kite.code*" } | ForEach-Object {
    $stoppedAny = $true
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
if ($stoppedAny) {
    Start-Sleep -Milliseconds 600
}

# Clean up stale WebView2 locks if present
foreach ($lockPath in @(
    "$env:LOCALAPPDATA\dev.kite.code\EBWebView\Default\LOCK",
    "$env:LOCALAPPDATA\dev.kite.code\EBWebView\EBWebView\Default\LOCK"
)) {
    if (Test-Path -LiteralPath $lockPath) {
        Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
    }
}

function Start-OnInteractiveDesktop {
    param (
        [Parameter(Mandatory = $true)]
        [string]$FilePath
    )

    $workDir = Split-Path -Parent $FilePath

    # Sandboxed agent shells sometimes set TEMP=C:\WINDOWS\TEMP, which breaks Add-Type compilation.
    if ([string]::IsNullOrWhiteSpace($env:TEMP) -or -not (Test-Path -LiteralPath $env:TEMP) -or ($env:TEMP -like "*\Windows\Temp*")) {
        $writableTemp = Join-Path $env:LOCALAPPDATA "Temp"
        if (-not (Test-Path -LiteralPath $writableTemp)) {
            New-Item -ItemType Directory -Force -Path $writableTemp | Out-Null
        }
        $env:TEMP = $writableTemp
        $env:TMP = $writableTemp
    }

    if (-not ("KiteDesktopLauncher" -as [type])) {
        $launcherSource = @"
using System;
using System.Runtime.InteropServices;

public class KiteDesktopLauncher {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CreateProcess(
        string lpApplicationName,
        string lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);

    public static int Launch(string appPath, string workingDir) {
        STARTUPINFO si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(si);
        si.lpDesktop = @"WinSta0\Default";
        string cmdLine = string.Format("\"{0}\"", appPath);
        PROCESS_INFORMATION pi = new PROCESS_INFORMATION();

        bool success = CreateProcess(
            appPath,
            cmdLine,
            IntPtr.Zero,
            IntPtr.Zero,
            false,
            0x01000200, // CREATE_BREAKAWAY_FROM_JOB | CREATE_NEW_PROCESS_GROUP
            IntPtr.Zero,
            workingDir,
            ref si,
            out pi
        );

        if (!success) {
            success = CreateProcess(
                appPath,
                cmdLine,
                IntPtr.Zero,
                IntPtr.Zero,
                false,
                0x00000200, // CREATE_NEW_PROCESS_GROUP
                IntPtr.Zero,
                workingDir,
                ref si,
                out pi
            );
        }

        if (!success) {
            int err = Marshal.GetLastWin32Error();
            throw new Exception("CreateProcess on WinSta0\\Default failed with error " + err);
        }

        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        return pi.dwProcessId;
    }
}
"@
        try {
            $cacheDir = Join-Path $env:LOCALAPPDATA "Kite Code\cache"
            $sha = [System.Security.Cryptography.SHA256]::Create()
            try {
                $hashBytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($launcherSource))
                $hashHex = ([System.BitConverter]::ToString($hashBytes) -replace '-', '').Substring(0, 12).ToLowerInvariant()
            } finally {
                $sha.Dispose()
            }
            $cachedDll = Join-Path $cacheDir "KiteUpdateLauncher-$hashHex.dll"
            if (-not (Test-Path -LiteralPath $cachedDll)) {
                try {
                    New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
                    $tmpDll = "$cachedDll.$PID.tmp.dll"
                    Add-Type -TypeDefinition $launcherSource -OutputAssembly $tmpDll -ErrorAction Stop
                    Move-Item -LiteralPath $tmpDll -Destination $cachedDll -Force -ErrorAction SilentlyContinue
                } catch {
                    # Fallback to in-memory compile below
                }
            }
            if (Test-Path -LiteralPath $cachedDll) {
                Add-Type -Path $cachedDll -ErrorAction Stop
            } else {
                Add-Type -TypeDefinition $launcherSource -ErrorAction Stop
            }
        } catch {
            Write-Warning "Failed to compile desktop launcher helper ($($_.Exception.Message)); falling back to Start-Process."
            Start-Process -FilePath $FilePath -WorkingDirectory $workDir
            return
        }
    }

    [void][KiteDesktopLauncher]::Launch($FilePath, $workDir)
}

$ProjectRoot = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }

$candidateInstalled = @(
    "$env:LOCALAPPDATA\Programs\Kite Code\kite-code.exe",
    "$env:LOCALAPPDATA\Kite Code\kite-code.exe",
    "$env:ProgramFiles\Kite Code\kite-code.exe"
)
$installedApp = $candidateInstalled | Where-Object { Test-Path $_ } | Select-Object -First 1

$fastSwapped = $false
if ($Fast) {
    $releaseBinCandidates = @(
        (Join-Path $ProjectRoot "src-tauri\target\release-local\kite-code.exe"),
        (Join-Path $ProjectRoot "src-tauri\target\release\kite-code.exe")
    ) | Where-Object { Test-Path -LiteralPath $_ } | Sort-Object { (Get-Item -LiteralPath $_).LastWriteTime } -Descending
    $releaseBin = $releaseBinCandidates | Select-Object -First 1
    if ($releaseBin -and $installedApp) {
        $installDir = Split-Path -Parent $installedApp
        Write-Host "Fast binary update (-Fast): swapping kite-code.exe directly from $releaseBin -> $installedApp ..." -ForegroundColor Cyan
        $tmpExe = "$installedApp.new.tmp"
        Copy-Item -LiteralPath $releaseBin -Destination $tmpExe -Force
        Move-Item -LiteralPath $tmpExe -Destination $installedApp -Force
        $cliCandidates = @(
            (Join-Path (Split-Path -Parent $releaseBin) "kite.exe"),
            (Join-Path $ProjectRoot "src-tauri\target\release\kite.exe")
        ) | Where-Object { Test-Path -LiteralPath $_ } | Sort-Object { (Get-Item -LiteralPath $_).LastWriteTime } -Descending
        $cliSrc = $cliCandidates | Select-Object -First 1
        if ($cliSrc) {
            $cliDst = Join-Path $installDir "kite.exe"
            try {
                $tmpCli = "$cliDst.new.tmp"
                Copy-Item -LiteralPath $cliSrc -Destination $tmpCli -Force
                Move-Item -LiteralPath $tmpCli -Destination $cliDst -Force
                Write-Host "Synced companion CLI: $cliDst" -ForegroundColor Green
            } catch {
                Write-Warning "Could not swap companion kite.exe ($($_.Exception.Message)); continuing."
            }
        }
        $fastSwapped = $true
        $SkipIconRefresh = $true
    } else {
        Write-Host "Fast binary swap unavailable (missing installed app or release binary); falling back to NSIS installer..." -ForegroundColor Yellow
    }
}

if (-not $fastSwapped) {
    $installer = Get-ChildItem -Path (Join-Path $ProjectRoot "src-tauri\target\release\bundle\nsis"), (Join-Path $ProjectRoot "src-tauri\target\release-local\bundle\nsis"), (Join-Path $ProjectRoot "dist") -Filter "*setup*.exe" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $installer) {
        Write-Error "Installer not found. Run 'npm run build:installer' first."
        exit 1
    }
    $installerPath = $installer.FullName

    Write-Host "Installing silently without user prompts (/S) from: $installerPath" -ForegroundColor Cyan
    Start-Process -FilePath $installerPath -ArgumentList "/S" -Wait

    $installedApp = $candidateInstalled | Where-Object { Test-Path $_ } | Select-Object -First 1
}

# Refresh Windows Shell / Taskbar icon cache using a versioned .ico path so Windows 11
# never serves a stale cached iIcon slot for the same kite-code.exe target path.
if ($installedApp -and (-not $SkipIconRefresh)) {
    try {
        $installDir = Split-Path -Parent $installedApp
        $appVer = (Get-Item -LiteralPath $installedApp).VersionInfo.ProductVersion
        if ([string]::IsNullOrWhiteSpace($appVer)) { $appVer = (Get-Date -Format "yyyyMMddHHmmss") }
        $appVerSafe = ($appVer -replace '[^0-9A-Za-z._-]', '_')
        $srcIco = Join-Path $ProjectRoot "src-tauri\icons\icon.ico"
        $iconTarget = "$installedApp,0"
        if (Test-Path -LiteralPath $srcIco) {
            Get-ChildItem -LiteralPath $installDir -Filter "app-icon-*.ico" -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -ne "app-icon-$appVerSafe.ico" } |
                Remove-Item -Force -ErrorAction SilentlyContinue
            $verIco = Join-Path $installDir "app-icon-$appVerSafe.ico"
            Copy-Item -LiteralPath $srcIco -Destination $verIco -Force
            $iconTarget = "$verIco,0"
        }

        if (-not ("KiteShellNotify" -as [type])) {
            Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class KiteShellNotify {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern void SHChangeNotify(int wEventId, uint uFlags, string dwItem1, IntPtr dwItem2);
    [DllImport("shell32.dll")]
    public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
"@ -ErrorAction SilentlyContinue
        }

        $wsh = New-Object -ComObject WScript.Shell
        foreach ($lnkPath in @(
            "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Kite Code.lnk",
            "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Kite Code.lnk",
            "$env:USERPROFILE\Desktop\Kite Code.lnk"
        )) {
            if (Test-Path -LiteralPath $lnkPath) {
                $sc = $wsh.CreateShortcut($lnkPath)
                $sc.IconLocation = $iconTarget
                $sc.Save()
                if ("KiteShellNotify" -as [type]) {
                    [KiteShellNotify]::SHChangeNotify(0x00002000, 0x0005, $lnkPath, [IntPtr]::Zero)
                }
            }
        }
        if ("KiteShellNotify" -as [type]) {
            [KiteShellNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
        }
        Start-Process -FilePath "ie4uinit.exe" -ArgumentList "-show" -WindowStyle Hidden -ErrorAction SilentlyContinue
    } catch {
        # Best-effort shell icon cache refresh
    }
}

if ($installedApp) {
    Write-Host "Launching updated Kite Code: $installedApp" -ForegroundColor Green
    Start-OnInteractiveDesktop -FilePath $installedApp
} else {
    $distBinary = Join-Path $ProjectRoot "src-tauri\target\release\kite-code.exe"
    Write-Host "Launching distribution binary: $distBinary" -ForegroundColor Green
    Start-OnInteractiveDesktop -FilePath $distBinary
}
Write-Host "Done! Kite Code is running." -ForegroundColor Green
