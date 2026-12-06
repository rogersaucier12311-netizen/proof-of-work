#!/data/data/com.termux/files/usr/bin/bash
# ============================================================================
# phone_audit.sh — Moto G 2026 phone audit (READ-ONLY)
# From: PHONE_AUDIT_PLAYBOOK.md (2026-11-15)
# This script inventories the phone. It NEVER moves, copies, deletes or
# renames anything, and it NEVER prints the contents of secret files
# (.env, *.pem, *.key, auth.json) — those are listed by NAME only.
#
# Run it plugged in, on Wi-Fi. Hashing 100 GB takes hours on a phone.
# Outputs land in ~/audit/ — send audit_summary.txt to Pax when it finishes.
# ============================================================================
set -u
AUDIT="$HOME/audit"
mkdir -p "$AUDIT"
cd "$AUDIT" || exit 1

echo "=== PHONE AUDIT — read-only ==="
echo "Outputs go to: $AUDIT"
echo "Scanning: ALL of shared storage (every folder — DCIM, Pictures, Documents,"
echo "Downloads, everything) + ALL of Termux home (code, databases, proot)"
echo "+ SD card / removable storage if one is present."
echo "Downloads is only where this script file itself lives — it is not the scan target."
echo ""

# --- 0. Keep Termux alive + storage access -------------------------------
termux-wake-lock 2>/dev/null || true

if [ ! -d "$HOME/storage/shared" ]; then
  echo "STOP: storage permission not granted yet."
  echo "Run: termux-setup-storage"
  echo "Tap Allow on the dialog, then run this script again."
  exit 1
fi

# --- 1. Tools (install only what is missing) -----------------------------
for tool in python3 rsync rclone ssh find du sha256sum; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Installing missing tool: $tool"
    pkg install -y python coreutils findutils rsync rclone openssh termux-api
    break
  fi
done

# --- 2. Storage breakdown (read-only) ------------------------------------
echo "--- Storage breakdown ---"
{
  echo "== df =="
  df -h /data /storage/emulated/0 2>/dev/null
  echo ""
  echo "== Top-level folders in shared storage =="
  du -sh ~/storage/shared/* 2>/dev/null | sort -rh | head -30
  echo ""
  echo "== Termux home size =="
  du -sh ~ 2>/dev/null
  du -sh ~/storage/dcim ~/storage/downloads ~/storage/pictures ~/storage/shared/Documents 2>/dev/null
  echo ""
  echo "== Largest single files in shared storage (top 20) =="
  find ~/storage/shared -type f -printf '%s\t%p\n' 2>/dev/null | sort -rn | head -20
} | tee storage_breakdown.txt
echo ""

# --- 3. AGIOS target hunt (filenames only — fast, no hashing) -------------
echo "--- AGIOS target hunt ---"
{
  echo "== Databases / core files (vevo.db, continuity*.db, atomic_library.db, *.db, *.sqlite) =="
  find ~/storage/shared "$HOME" -type f \( -iname 'vevo.db' -o -iname 'continuity*.db' -o -iname 'atomic_library.db' -o -iname '*.sqlite' -o -iname '*.db' \) 2>/dev/null
  echo ""
  echo "== continuity_engine.py and sovereign_core =="
  find ~/storage/shared "$HOME" \( -iname 'continuity_engine.py' -o -iname '*sovereign_core*' \) 2>/dev/null
  echo ""
  echo "== Tri-Ladderal files =="
  find ~/storage/shared "$HOME" -type f -iname '*tri*ladderal*' 2>/dev/null
  find ~/storage/shared "$HOME" -type f -iname '*ladder*' 2>/dev/null
  echo ""
  echo "== Python files in Termux home (count + largest 30) =="
  find "$HOME" -type f -name '*.py' 2>/dev/null | tee python_files.txt | wc -l
  find "$HOME" -type f -name '*.py' -printf '%s\t%p\n' 2>/dev/null | sort -rn | head -30
} | tee agios_targets.txt
echo ""

# --- 4. Full inventory manifest (SHA-256 per file) ------------------------
# This is the slow part. Shared storage first, then Termux home, separately.
cat > manifest.py <<'PYEOF'
#!/usr/bin/env python3
"""Phone inventory manifest: path, size, mtime, SHA-256, extension.
Usage:  python3 manifest.py <root> <output.csv>
Read-only: never modifies, moves or deletes anything.
"""
import csv, hashlib, os, sys, datetime

def sha256_of(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()

def main(root, out):
    root = os.path.abspath(root)
    n = 0
    errors = 0
    with open(out, 'w', newline='', encoding='utf-8') as fh:
        w = csv.writer(fh)
        w.writerow(['path', 'size_bytes', 'mtime_iso', 'sha256', 'extension'])
        for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
            dirnames[:] = [d for d in dirnames if d not in ('Android',)]
            for name in sorted(filenames):
                p = os.path.join(dirpath, name)
                try:
                    st = os.lstat(p)
                    if not os.path.isfile(p):
                        continue
                    mtime = datetime.datetime.fromtimestamp(st.st_mtime).isoformat()
                    ext = os.path.splitext(name)[1].lower()
                    w.writerow([p, st.st_size, mtime, sha256_of(p), ext])
                    n += 1
                    if n % 500 == 0:
                        print(f'{n} files hashed...', flush=True)
                except Exception as e:
                    errors += 1
                    print(f'ERROR {p}: {e}', file=sys.stderr)
    print(f'DONE: {n} files, {errors} errors -> {out}')

if __name__ == '__main__':
    if len(sys.argv) != 3:
        print('Usage: python3 manifest.py <root> <output.csv>')
        sys.exit(2)
    main(sys.argv[1], sys.argv[2])
PYEOF

echo "--- Manifest: shared storage (slow — hours on 100 GB) ---"
python3 manifest.py ~/storage/shared shared_manifest.csv
echo "--- Manifest: Termux home ---"
python3 manifest.py ~ termux_home_manifest.csv
echo ""
# --- 4b. Removable / SD storage, if present ---
for d in /storage/*/; do
  case "$d" in
    /storage/emulated/*|/storage/self/*) continue ;;
  esac
  name=$(basename "$d")
  if [ -d "$d" ]; then
    echo "--- Manifest: removable storage $d ---"
    python3 manifest.py "$d" "sd_${name}_manifest.csv" || echo "could not scan $d"
  fi
done
echo ""
wc -l shared_manifest.csv termux_home_manifest.csv sd_*_manifest.csv 2>/dev/null
echo ""

# --- 5. File-type counts, duplicates, sensitive names, resume, photos -----
echo "--- Summarising manifests ---"
python3 - <<'PYEOF' 2>&1 | tee summary_tables.txt
import csv, collections, glob
manifests = ['shared_manifest.csv', 'termux_home_manifest.csv'] + sorted(glob.glob('sd_*_manifest.csv'))
for f in manifests:
    by_ext = collections.Counter()
    bytes_ext = collections.Counter()
    try:
        with open(f, newline='', encoding='utf-8') as fh:
            for row in csv.DictReader(fh):
                by_ext[row['extension'] or '(none)'] += 1
                bytes_ext[row['extension'] or '(none)'] += int(row['size_bytes'])
    except FileNotFoundError:
        print(f, 'not yet run'); continue
    print(f'--- {f} ---')
    for ext, c in by_ext.most_common(25):
        print(f'{ext:12} {c:6} files  {bytes_ext[ext]/1e9:8.2f} GB')

seen = collections.defaultdict(list)
for f in manifests:
    try:
        with open(f, newline='', encoding='utf-8') as fh:
            for row in csv.DictReader(fh):
                seen[row['sha256']].append((f, row['path'], int(row['size_bytes'])))
    except FileNotFoundError:
        pass
dups = {h: v for h, v in seen.items() if len(v) > 1}
wasted = sum(v[0][2] * (len(v) - 1) for v in dups.values())
print(f'duplicate groups: {len(dups)}  reclaimable if one copy kept: {wasted/1e9:.2f} GB')
with open('duplicates.csv', 'w', newline='', encoding='utf-8') as fh:
    w = csv.writer(fh); w.writerow(['sha256', 'size_bytes', 'paths'])
    for h, v in sorted(dups.items(), key=lambda kv: -kv[1][0][2]):
        w.writerow([h, v[0][2], ' | '.join(p for _, p, _ in v)])
print('wrote duplicates.csv — review BEFORE deleting any duplicate; keep at least one copy of each group')
PYEOF
echo ""

# Sensitive files — NAMES ONLY, never contents
find ~/storage/shared "$HOME" -type f \( -iname '.env*' -o -iname '*.pem' -o -iname '*.key' -o -iname '*secret*' -o -iname '*credential*' -o -iname 'auth.json' \) 2>/dev/null > sensitive_names.txt
echo "sensitive files (names only): $(wc -l < sensitive_names.txt)"

# Resume hunt
find ~/storage/shared "$HOME" -type f \( -iname '*resume*' -o -iname '*cv*' -o -iname '*curriculum*' \) 2>/dev/null > resume_hunt.txt
echo "resume candidates: $(wc -l < resume_hunt.txt)"

# The 238 phone-camera photos, 2026-03-30 -> 2026-05-08
find ~/storage/dcim ~/storage/pictures -type f -newermt '2026-03-30' ! -newermt '2026-05-09' 2>/dev/null > photos_mar-may_2026.txt
echo "photos 2026-03-30 to 2026-05-08: $(wc -l < photos_mar-may_2026.txt)"
echo "total camera photos: $(find ~/storage/dcim -type f 2>/dev/null | wc -l)"
echo ""

# --- 6. Summary -----------------------------------------------------------
{
  echo "PHONE AUDIT SUMMARY — $(date)"
  echo ""
  echo "== Storage =="
  cat storage_breakdown.txt
  echo ""
  echo "== AGIOS targets found =="
  cat agios_targets.txt
  echo ""
  echo "== File types + duplicates =="
  cat summary_tables.txt
  echo ""
  echo "== Counts =="
  echo "shared manifest rows: $(wc -l < shared_manifest.csv 2>/dev/null)"
  echo "termux home manifest rows: $(wc -l < termux_home_manifest.csv 2>/dev/null)"
  echo "sd/removable manifest rows: $(cat sd_*_manifest.csv 2>/dev/null | wc -l)"
  echo "sensitive files (names only): $(wc -l < sensitive_names.txt)"
  echo "resume candidates: $(wc -l < resume_hunt.txt)"
  echo "photos 2026-03-30 to 2026-05-08: $(wc -l < photos_mar-may_2026.txt)"
  echo ""
  echo "== Files in ~/audit/ =="
  ls -la "$AUDIT"
} > audit_summary.txt

echo "=== DONE ==="
echo "Send audit_summary.txt to Pax (and agios_targets.txt if it is short)."
echo "Do NOT delete anything yet — this was read-only inventory only."
termux-wake-unlock 2>/dev/null || true
