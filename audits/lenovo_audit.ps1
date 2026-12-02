# lenovo_audit.ps1 — Lenovo AIO audit (READ-ONLY)
# Built from LENOVO_AUDIT_PLAYBOOK.md (2026-11-15), mirroring the phone audit script.
# What it does: storage breakdown, WSL2/Ubuntu check, 1 TB drive check, Syncthing folder
# locations, an AGIOS target hunt, a full SHA-256 manifest of your data folders, file-type
# counts, duplicates, sensitive-name list (names only), resume hunt, Codex/Ollama/Docker
# inventory, and the Mar-May 2026 photo hunt. NOTHING is moved, deleted, renamed or synced.
# Outputs go to $env:USERPROFILE\Audit. Hashing 100-200 GB takes a long time (hours) —
# that is expected; run it in a window you leave open, plugged in.
# Run:  powershell -ExecutionPolicy Bypass -File .\lenovo_audit.ps1
# Quick test first (manifests only Documents, name-only AGIOS hunt):
#        powershell -ExecutionPolicy Bypass -File .\lenovo_audit.ps1 -QuickTest

param(
    [switch]$QuickTest
)

$ErrorActionPreference = 'Continue'
$AuditDir = "$env:USERPROFILE\Audit"
New-Item -ItemType Directory -Force -Path $AuditDir | Out-Null
Set-Location $AuditDir
try { Start-Transcript -Path "$AuditDir\audit_run.log" -Append -ErrorAction Stop } catch { Write-Host "Transcript not started: $($_.Exception.Message)" }

Write-Host "=== LENOVO AUDIT — read-only ==="
Write-Host "Outputs go to: $AuditDir"
Write-Host "Mode: $(if ($QuickTest) { 'QUICK TEST (Documents manifest only)' } else { 'FULL (all data folders, hashing everything — takes hours)' })"
Write-Host "Nothing will be moved, deleted or synced. Close Codex, Ollama and Docker Desktop first if they are running."
Write-Host ""

function Write-Section {
    param([string]$Title, [string]$OutFile, [scriptblock]$Body)
    Write-Host "--- $Title ---"
    & $Body | Tee-Object -FilePath $OutFile -Append | Out-Host
    Write-Host ""
}

function New-AuditManifest {
    param(
        [Parameter(Mandatory)][string]$Root,
        [Parameter(Mandatory)][string]$OutCsv,
        [string[]]$ExcludePrefix = @()
    )
    $Root = (Resolve-Path $Root).Path
    Write-Host "--- Manifest: $Root (slow — hashing every file) ---"
    $files = Get-ChildItem -Path $Root -Recurse -File -Force -ErrorAction SilentlyContinue |
        Where-Object {
            $keep = $true
            foreach ($prefix in $ExcludePrefix) {
                if ($_.FullName.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { $keep = $false; break }
            }
            $keep
        }
    $count = 0; $errs = 0
    $results = foreach ($f in $files) {
        $count++
        if ($count % 500 -eq 0) { Write-Host "$count files hashed in $Root..." }
        try {
            $h = (Get-FileHash -Algorithm SHA256 -LiteralPath $f.FullName -ErrorAction Stop).Hash
            [PSCustomObject]@{
                Path      = $f.FullName
                SizeBytes = $f.Length
                Mtime     = $f.LastWriteTime.ToString('o')
                SHA256    = $h
                Extension = $f.Extension.ToLower()
            }
        } catch {
            $errs++
            Write-Warning "ERROR $($f.FullName): $($_.Exception.Message)"
        }
    }
    $results | Export-Csv -LiteralPath $OutCsv -NoTypeInformation -Encoding UTF8
    Write-Host "DONE: $($results.Count) files -> $OutCsv (errors: $errs)"
    return $results.Count
}

# --- 1. Storage breakdown ---
Write-Section 'Storage (drives, disks, volumes)' "$AuditDir\storage_breakdown.txt" {
    Write-Output "== Get-PSDrive =="
    Get-PSDrive -PSProvider FileSystem | Select-Object Name, Used, Free,
        @{N='FreeGB'; E={[math]::Round($_.Free/1GB,2)}},
        @{N='UsedGB'; E={[math]::Round($_.Used/1GB,2)}} | Format-Table -AutoSize | Out-String
    Write-Output "== Get-Disk =="
    try { Get-Disk -ErrorAction Stop | Select-Object Number, FriendlyName, Size, PartitionStyle, OperationalStatus | Format-Table -AutoSize | Out-String } catch { "Get-Disk failed: $($_.Exception.Message)" }
    Write-Output "== Get-Partition =="
    try { Get-Partition -ErrorAction Stop | Select-Object DiskNumber, DriveLetter, Size, Type | Format-Table -AutoSize | Out-String } catch { "Get-Partition failed: $($_.Exception.Message)" }
    Write-Output "== Get-Volume =="
    try { Get-Volume -ErrorAction Stop | Select-Object DriveLetter, FileSystemLabel, FileSystem, Size, SizeRemaining | Format-Table -AutoSize | Out-String } catch { "Get-Volume failed: $($_.Exception.Message)" }
    Write-Output "== Physical disks over 900 GB (the 1 TB drive?) =="
    try { Get-Disk -ErrorAction Stop | Where-Object { $_.Size -gt 900GB } | Select-Object Number, FriendlyName, Size, OperationalStatus | Format-Table -AutoSize | Out-String } catch { "Get-Disk failed: $($_.Exception.Message)" }
}

# --- 2. WSL2 / Ubuntu ---
Write-Section 'WSL2 / Ubuntu' "$AuditDir\wsl_check.txt" {
    if (-not (Get-Command wsl -ErrorAction SilentlyContinue)) {
        "wsl.exe not found on PATH — WSL may not be installed."
    } else {
        Write-Output "== wsl --status =="
        wsl --status 2>&1 | Out-String
        Write-Output "== wsl --list --verbose =="
        $wslList = wsl --list --verbose 2>&1
        $wslList | Out-String
        $wslList | Out-File "$AuditDir\wsl_distros.txt" -Encoding UTF8
        Write-Output "== Distro registry (BasePath) =="
        try {
            Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' -ErrorAction Stop |
                ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue } |
                Select-Object DistributionName, BasePath | Format-Table -AutoSize | Out-String
        } catch { "Lxss registry read failed: $($_.Exception.Message)" }
        Write-Output "== ext4.vhdx files =="
        Get-ChildItem "$env:LOCALAPPDATA\Packages\CanonicalGroupLimited.Ubuntu*\LocalState\ext4.vhdx" -ErrorAction SilentlyContinue |
            Select-Object FullName, @{N='SizeGB'; E={[math]::Round($_.Length/1GB,2)}}, LastWriteTime | Format-Table -AutoSize | Out-String
        # Pick the Ubuntu distro (first non-docker-desktop entry) and look inside it.
        $distro = $null
        foreach ($line in $wslList) {
            $t = "$line".Trim()
            if (-not $t) { continue }
            if ($t -match '^NAME\s') { continue }
            $name = ($t -replace '^\*\s*','' -split '\s+')[0]
            if ($name -and $name -notmatch '^docker-desktop') { $distro = $name; break }
        }
        if ($distro) {
            "Ubuntu distro detected: $distro"
            Write-Output "== Inside Ubuntu ($distro): df, lsblk, home sizes, largest files, counts =="
            $bashCmd = @'
df -hT
echo "--- lsblk ---"
lsblk -f 2>/dev/null
echo "--- home sizes ---"
du -sh ~ /home/* 2>/dev/null | sort -rh | head -20
echo "--- largest files in home (top 50) ---"
find ~ -type f -printf "%s %p\n" 2>/dev/null | sort -rn | head -50
echo "--- counts ---"
echo "all files in home: $(find ~ -type f 2>/dev/null | wc -l)"
echo "python files: $(find ~ -type f -name '*.py' 2>/dev/null | wc -l)"
echo "db files: $(find ~ -type f -name '*.db' 2>/dev/null | wc -l)"
echo "--- codex / ollama / aider ---"
ls -la ~/.codex 2>/dev/null; ls ~/.codex/sessions 2>/dev/null | head
ls -la ~/.ollama/models 2>/dev/null
which aider ollama docker codex python3 2>/dev/null
echo "--- V1 core content search (paths only) ---"
grep -ril --include="*.py" -e "atomic" -e "graph" -e "continuity" ~ 2>/dev/null | head -50
'@
            wsl -d $distro -- bash -c $bashCmd 2>&1 | Out-String
        } else {
            "No Ubuntu distro detected in 'wsl --list --verbose' — inside-Ubuntu checks skipped."
        }
    }
}

# --- 3. Syncthing — where did the phone files land? ---
Write-Section 'Syncthing folders (from config, paths only)' "$AuditDir\syncthing_folders.txt" {
    if (Get-Command syncthing -ErrorAction SilentlyContinue) { "syncthing binary: $((Get-Command syncthing).Source)" } else { "syncthing binary not on PATH (the app may still be installed)." }
    $cfgPaths = @("$env:LOCALAPPDATA\Syncthing\config.xml", "$env:APPDATA\Syncthing\config.xml")
    $found = $false
    foreach ($cfg in $cfgPaths) {
        if (Test-Path $cfg) {
            $found = $true
            "Config: $cfg"
            try {
                [xml]$xml = Get-Content $cfg -Raw -ErrorAction Stop
                foreach ($folder in $xml.configuration.folder) {
                    "  Folder label='$($folder.label)' id='$($folder.id)' path='$($folder.path)' type='$($folder.type)'"
                }
                "  (API key and device IDs are in this file — NOT printed here.)"
            } catch { "  Could not parse config.xml: $($_.Exception.Message)" }
        }
    }
    if (-not $found) { "No Syncthing config.xml found at the usual paths — check the Syncthing app for its folder list." }
    Write-Output "== Syncthing marker folders on this machine (APEX_MASTER / RS_OS_INTAKE / AGIOS_SYNC / AUM_HIVE_Cluster) =="
    foreach ($marker in 'APEX_MASTER','RS_OS_INTAKE','AGIOS_SYNC','AUM_HIVE_Cluster') {
        $hits = Get-ChildItem -Path $env:USERPROFILE -Directory -Filter $marker -Recurse -Force -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty FullName
        if ($hits) { $hits | ForEach-Object { "  $marker -> $_" } } else { "  $marker not found under $env:USERPROFILE" }
    }
}

# --- 4. Manifests (the main event) ---
$manifestFiles = @()
if ($QuickTest) {
    $n = New-AuditManifest -Root "$env:USERPROFILE\Documents" -OutCsv "$AuditDir\manifest_documents.csv"
    $manifestFiles += "$AuditDir\manifest_documents.csv"
} else {
    # (a) User profile, minus AppData (browser caches etc.) and minus the Audit folder itself.
    $n = New-AuditManifest -Root $env:USERPROFILE -OutCsv "$AuditDir\manifest_profile.csv" -ExcludePrefix "$env:USERPROFILE\AppData\", $AuditDir
    $manifestFiles += "$AuditDir\manifest_profile.csv"

    # (b) Non-system top-level folders on C: (C:\AUM_HIVE_Cluster, C:\AGIOS_SYNC, C:\AGIOS, ...)
    $skipC = @('Windows','Program Files','Program Files (x86)','ProgramData','PerfLogs','Recovery','System Volume Information','$Recycle.Bin','Documents and Settings','MSOCache','Intel','OneDriveTemp')
    $cTop = Get-ChildItem -Path 'C:\' -Directory -Force -ErrorAction SilentlyContinue |
        Where-Object { $skipC -notcontains $_.Name -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) }
    foreach ($dir in $cTop) {
        $safe = ($dir.Name -replace '[^A-Za-z0-9]+','_').ToLower()
        $n = New-AuditManifest -Root $dir.FullName -OutCsv "$AuditDir\manifest_c_$safe.csv"
        $manifestFiles += "$AuditDir\manifest_c_$safe.csv"
    }

    # (c) Every other fixed drive, whole-drive manifest.
    try {
        $otherDrives = Get-Volume -ErrorAction Stop | Where-Object { $_.DriveType -eq 'Fixed' -and $_.DriveLetter -and $_.DriveLetter -ne 'C' }
    } catch { $otherDrives = @() }
    foreach ($vol in $otherDrives) {
        $letter = $vol.DriveLetter
        $n = New-AuditManifest -Root "${letter}:\" -OutCsv "$AuditDir\manifest_${letter}.csv"
        $manifestFiles += "$AuditDir\manifest_${letter}.csv"
    }
}
$manifestFiles | Out-File "$AuditDir\manifest_list.txt" -Encoding UTF8
Write-Host ""

# --- 5. Everything below is derived from the manifests (no re-scanning) ---
$all = foreach ($mf in $manifestFiles) {
    if (Test-Path $mf) { Import-Csv -LiteralPath $mf }
}
Write-Host "Manifest rows loaded: $($all.Count)"
Write-Host ""

# --- 5a. AGIOS targets ---
$agios = $all | Where-Object {
    $_.Path -match 'vevo\.db$|continuity.*\.db$|atomic_library\.db$|\.sqlite$|continuity_engine\.py$|sovereign_core|tri.?ladderal|xoveirouter\.py$|apex_phone_build\.db$|apex_ingest\.py$'
}
$agios | Select-Object Path, SizeBytes, Mtime | Format-Table -AutoSize |
    Out-File "$AuditDir\agios_targets.txt" -Encoding UTF8
Write-Host "AGIOS target hits: $($agios.Count) -> agios_targets.txt"

# Largest files (top 30, from manifests)
$all | Sort-Object { [long]$_.SizeBytes } -Descending | Select-Object -First 30 Path,
    @{N='SizeGB'; E={[math]::Round([long]$_.SizeBytes/1GB,2)}}, Mtime |
    Format-Table -AutoSize | Out-File "$AuditDir\largest_files.txt" -Encoding UTF8

# --- 5b. File-type counts + duplicates ---
$typeLines = foreach ($mf in $manifestFiles) {
    if (-not (Test-Path $mf)) { continue }
    "--- $mf ---"
    Import-Csv -LiteralPath $mf | Group-Object Extension |
        Select-Object @{N='Ext'; E={$_.Name}}, Count,
            @{N='TotalGB'; E={[math]::Round(($_.Group | Measure-Object -Property SizeBytes -Sum).Sum/1GB,2)}} |
        Sort-Object TotalGB -Descending | Select-Object -First 25 |
        Format-Table -AutoSize | Out-String
}
$typeLines | Out-File "$AuditDir\summary_tables.txt" -Encoding UTF8

$dups = @($all | Group-Object SHA256 | Where-Object Count -gt 1)
$reclaim = 0
foreach ($g in $dups) { $reclaim += [long]$g.Group[0].SizeBytes * ($g.Count - 1) }
"duplicate groups: $($dups.Count)  reclaimable if one copy kept: $([math]::Round($reclaim/1GB,2)) GB" |
    Out-File "$AuditDir\summary_tables.txt" -Append -Encoding UTF8
$dups | ForEach-Object {
    [PSCustomObject]@{ SHA256 = $_.Name; SizeBytes = $_.Group[0].SizeBytes; Count = $_.Count; Paths = ($_.Group.Path -join ' | ') }
} | Export-Csv "$AuditDir\duplicates.csv" -NoTypeInformation -Encoding UTF8
Write-Host "Duplicate groups: $($dups.Count), reclaimable $([math]::Round($reclaim/1GB,2)) GB -> duplicates.csv"
Write-Host "Review duplicates.csv BEFORE deleting any duplicate; keep at least one copy of each group."
Write-Host ""

# --- 5c. Sensitive files (names only) ---
$all | Where-Object {
    $name = Split-Path $_.Path -Leaf
    $name -like '.env*' -or $_.Extension -in '.pem','.key' -or
    $name -like '*secret*' -or $name -like '*credential*' -or $name -eq 'auth.json'
} | Select-Object Path, SizeBytes, Mtime |
    Export-Csv "$AuditDir\sensitive_names.csv" -NoTypeInformation -Encoding UTF8
Write-Host "Sensitive files (names only): $((Import-Csv "$AuditDir\sensitive_names.csv").Count) -> sensitive_names.csv"
Write-Host ""

# --- 5d. Resume hunt ---
$all | Where-Object {
    $leaf = Split-Path $_.Path -Leaf
    $leaf -match '(?i)resume' -and $_.Path -notmatch 'node_modules'
} | Select-Object Path, SizeBytes, Mtime |
    Export-Csv "$AuditDir\resume_hunt.csv" -NoTypeInformation -Encoding UTF8
Write-Host "Resume candidates: $((Import-Csv "$AuditDir\resume_hunt.csv").Count) -> resume_hunt.csv"
Write-Host ""

# --- 5e. Photo hunt: Mar 30 – May 8, 2026 (by LastWriteTime) ---
$from = Get-Date '2026-03-30'; $to = Get-Date '2026-05-09'
$photos = $all | Where-Object {
    $_.Extension -in '.jpg','.jpeg','.png','.heic','.webp','.gif' -and
    [datetime]$_.Mtime -ge $from -and [datetime]$_.Mtime -lt $to
}
$photos | Select-Object Path, SizeBytes, Mtime |
    Export-Csv "$AuditDir\photos_mar-may_2026.csv" -NoTypeInformation -Encoding UTF8
Write-Host "Photos 2026-03-30 to 2026-05-08: $($photos.Count) -> photos_mar-may_2026.csv"
Write-Host ""

# --- 6. Codex inventory (names/dates only — never auth.json contents) ---
Write-Section 'Codex inventory' "$AuditDir\codex_inventory.txt" {
    $CodexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { "$env:USERPROFILE\.codex" }
    "CODEX_HOME = $CodexHome"
    "Exists: $(Test-Path $CodexHome)"
    $sessions = Get-ChildItem "$CodexHome\sessions" -Recurse -File -Filter 'rollout-*.jsonl' -ErrorAction SilentlyContinue
    $sessSize = ($sessions | Measure-Object -Property Length -Sum).Sum
    if (-not $sessSize) { $sessSize = 0 }
    "Sessions: $($sessions.Count) files, $([math]::Round($sessSize/1MB,2)) MB"
    "Newest sessions:"
    $sessions | Sort-Object LastWriteTime -Descending | Select-Object -First 20 FullName, Length, LastWriteTime | Format-Table -AutoSize | Out-String
    "config.toml present: $(Test-Path "$CodexHome\config.toml")"
    "auth.json exists: $(Test-Path "$CodexHome\auth.json")  (DO NOT open, copy to cloud, or paste it.)"
}

# --- 7. Ollama / Docker / n8n / Aider inventory ---
Write-Section 'Ollama / Docker / n8n / Aider' "$AuditDir\tools_inventory.txt" {
    "OLLAMA_MODELS = $($env:OLLAMA_MODELS)"
    if (Get-Command ollama -ErrorAction SilentlyContinue) { ollama list 2>&1 | Out-String } else { "ollama not on PATH" }
    $ollamaSize = (Get-ChildItem "$env:USERPROFILE\.ollama\models" -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    if (-not $ollamaSize) { $ollamaSize = 0 }
    "Ollama models on disk: $([math]::Round($ollamaSize/1GB,2)) GB"
    if (Get-Command docker -ErrorAction SilentlyContinue) {
        docker ps -a --format '{{.Names}} {{.Status}} {{.Image}}' 2>&1 | Out-String
        docker volume ls 2>&1 | Out-String
    } else { "docker not on PATH" }
    ".n8n exists: $(Test-Path "$env:USERPROFILE\.n8n")"
    ".aider.conf.yml exists: $(Test-Path "$env:USERPROFILE\.aider.conf.yml")"
    if (Get-Command codex -ErrorAction SilentlyContinue) { "codex: $((Get-Command codex).Source)" }
    if (Get-Command aider -ErrorAction SilentlyContinue) { "aider: $((Get-Command aider).Source)" }
    if (Get-Command rclone -ErrorAction SilentlyContinue) { "rclone: $((Get-Command rclone).Source)" }
    if (Get-Command git -ErrorAction SilentlyContinue) { "git: $((Get-Command git).Source)" }
    if (Get-Command python -ErrorAction SilentlyContinue) { "python: $((Get-Command python).Source)" }
}

# --- 8. Summary ---
$summary = @"
LENOVO AUDIT SUMMARY — $(Get-Date -Format 'ddd MMM dd HH:mm:ss yyyy')
Mode: $(if ($QuickTest) { 'QUICK TEST' } else { 'FULL' })

== Storage ==
$(Get-Content "$AuditDir\storage_breakdown.txt" -Raw)

== WSL2 ==
$(Get-Content "$AuditDir\wsl_check.txt" -Raw)

== Syncthing folders ==
$(Get-Content "$AuditDir\syncthing_folders.txt" -Raw)

== Largest files (top 30) ==
$(Get-Content "$AuditDir\largest_files.txt" -Raw)

== AGIOS targets found ==
$(Get-Content "$AuditDir\agios_targets.txt" -Raw)

== File types + duplicates ==
$(Get-Content "$AuditDir\summary_tables.txt" -Raw)

== Counts ==
manifest rows: $($all.Count)
sensitive files (names only): $((Import-Csv "$AuditDir\sensitive_names.csv").Count)
resume candidates: $((Import-Csv "$AuditDir\resume_hunt.csv").Count)
photos 2026-03-30 to 2026-05-08: $($photos.Count)

== Files in $AuditDir ==
$(Get-ChildItem $AuditDir | Format-Table Name, Length, LastWriteTime -AutoSize | Out-String)
"@
$summary | Out-File "$AuditDir\audit_summary.txt" -Encoding UTF8

try { Stop-Transcript } catch { }
Write-Host "=== DONE ==="
Write-Host "Send audit_summary.txt to Pax (and agios_targets.txt if it is short)."
Write-Host "Do NOT delete anything yet — this was read-only inventory only."
