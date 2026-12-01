$ErrorActionPreference = 'Stop'
if (Test-Path Env:TEST_COCKPIT_API_KEY) { throw 'Use a clean PowerShell session' }
$codex = (Get-Command codex.exe -CommandType Application -ErrorAction Stop).Source
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
$runner = Join-Path $PSScriptRoot '..\test\upstream-gateway\native-agent.cjs'
$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = $node
$start.Arguments = '"{0}" "{1}"' -f $runner, $codex
$start.UseShellExecute = $false
$secret = Read-Host 'Supplier API key' -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
    $start.EnvironmentVariables['TEST_COCKPIT_API_KEY'] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    $gateway = [Diagnostics.Process]::Start($start)
} finally {
    $start.EnvironmentVariables.Remove('TEST_COCKPIT_API_KEY')
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    $secret.Dispose()
}
try {
    $gateway.WaitForExit()
    $result = $gateway.ExitCode
} finally {
    $gateway.Dispose()
}
if ($result -ne 0) { throw "Native Agent session exited $result" }

