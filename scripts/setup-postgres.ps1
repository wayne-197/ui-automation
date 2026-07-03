$ErrorActionPreference = "Stop"

$postgresPassword = $env:POSTGRES_PASSWORD
if (-not $postgresPassword) {
  $securePassword = Read-Host "Enter a local PostgreSQL postgres-user password" -AsSecureString
  $postgresPassword = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
  )
}

Write-Host "Installing PostgreSQL 16 on port 5432..."
choco install postgresql16 -y --params "/Password:$postgresPassword /Port:5432" --ia '--enable-components server,commandlinetools'

$possibleBinDirs = @(
  "C:\Program Files\PostgreSQL\16\bin",
  "C:\Program Files\PostgreSQL\17\bin",
  "C:\Program Files\PostgreSQL\18\bin"
)

$postgresBin = $possibleBinDirs | Where-Object { Test-Path (Join-Path $_ "createdb.exe") } | Select-Object -First 1
if (-not $postgresBin) {
  throw "Could not find PostgreSQL command-line tools after install."
}

$env:Path = "$postgresBin;$env:Path"
$env:PGPASSWORD = $postgresPassword

Write-Host "Waiting for PostgreSQL to accept connections..."
for ($i = 0; $i -lt 30; $i++) {
  & (Join-Path $postgresBin "psql.exe") -h 127.0.0.1 -U postgres -d postgres -c "select 1" | Out-Null
  if ($LASTEXITCODE -eq 0) {
    break
  }
  Start-Sleep -Seconds 2
}

Write-Host "Creating ui_automation database if needed..."
$exists = & (Join-Path $postgresBin "psql.exe") -h 127.0.0.1 -U postgres -d postgres -tAc "select 1 from pg_database where datname = 'ui_automation'"
if ($exists.Trim() -ne "1") {
  & (Join-Path $postgresBin "createdb.exe") -h 127.0.0.1 -U postgres ui_automation
}

Write-Host ""
Write-Host "PostgreSQL setup complete."
Write-Host "Set DATABASE_URL in .env using your local PostgreSQL password."
Read-Host "Press Enter to close"
