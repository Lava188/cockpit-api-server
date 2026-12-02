param([Parameter(Mandatory=$true)][ValidateSet('Initialize','Verify')][string]$Mode, [string]$TestParent)
$ErrorActionPreference = 'Stop'
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $known = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    if (-not $known) { throw 'Missing private storage' }
    $parent = [IO.Path]::GetFullPath($(if ($TestParent) { $TestParent } else { $known }))
    if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($parent)).DriveType -ne 'Fixed') { throw 'Local disk required' }
    $root = Join-Path $parent 'ShopTNS-B2-Private'
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
    $kind = [Security.AccessControl.AccessControlType]::Allow
    $rights = [Security.AccessControl.FileSystemRights]::FullControl
    $inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    for ($dir = [IO.DirectoryInfo]::new($parent); $dir; $dir = $dir.Parent) {
        if (-not $dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe private parent' }
    }
    if ($Mode -eq 'Initialize' -and -not (Test-Path -LiteralPath $root)) {
        $acl = [Security.AccessControl.DirectorySecurity]::new()
        $acl.SetOwner($identity)
        $acl.SetAccessRuleProtection($true, $false)
        foreach ($sid in @($identity,$system)) {
            $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,$rights,$inherit,'None',$kind))
        }
        [void][IO.Directory]::CreateDirectory($root, $acl)
    }
    function Confirm-PrivateItem($item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse point rejected' }
        $acl = Get-Acl -LiteralPath $item.FullName
        $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
        if ($owner -ne $identity.Value -and ($item.FullName -eq $root -or $owner -ne 'S-1-5-32-544')) {
            throw 'Wrong owner'
        }
        if ($item.FullName -eq $root -and -not $acl.AreAccessRulesProtected) { throw 'Inherited root ACL' }
        $rules = $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
        $hasOwner = $false
        foreach ($rule in $rules) {
            if ($rule.IdentityReference.Value -notin @($identity.Value,$system.Value) -or $rule.AccessControlType -ne $kind) {
                throw 'Untrusted access rule'
            }
            if ($rule.IdentityReference.Value -eq $identity.Value -and ($rule.FileSystemRights -band $rights) -eq $rights) {
                if (-not $item.PSIsContainer -or (($rule.InheritanceFlags -band $inherit) -eq $inherit -and
                    $rule.PropagationFlags -eq [Security.AccessControl.PropagationFlags]::None)) { $hasOwner = $true }
            }
        }
        if (-not $hasOwner) { throw 'Missing owner rule' }
        if ($item.PSIsContainer) { Get-ChildItem -LiteralPath $item.FullName -Force | ForEach-Object { Confirm-PrivateItem $_ } }
    }
    $store = Get-Item -LiteralPath $root -Force
    if (-not $store.PSIsContainer) { throw 'Private directory required' }
    Confirm-PrivateItem $store
    [Console]::WriteLine($root)
} catch {
    [Console]::Error.WriteLine('PRIVATE_STORE_REJECTED')
    exit 1
}
