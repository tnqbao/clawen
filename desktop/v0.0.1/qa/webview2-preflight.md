# Windows installer WebView2 preflight

The installer uses Microsoft's documented Evergreen runtime registration in
HKLM (32-bit registry view on 64-bit Windows) and the shared HKCU view.
Either registered version greater than zero satisfies the check. The check
does not prove a registered runtime is healthy or detect later removal.
There is no bootstrap download, privilege escalation or install-only mode.

The focused fixture calls the exact installer predicate with synthetic
registration values. It never reads or writes the registry.

From this directory, compile and run it on an isolated Windows QA environment:

```powershell
makensis webview2-preflight-fixture.nsi
$p = Start-Process .\webview2-preflight-fixture.exe -Wait -PassThru
$p.ExitCode
```

Exit code 0 means every case passed. A separate native installer lifecycle
test on disposable Windows VMs is still required: absent runtime must stop
with a nonzero exit and no app files/shortcuts/registry entries; per-user and
per-machine installs must allow setup; upgrade and uninstall must preserve
user data. The predicate fixture does not test real Windows registration or
that lifecycle. Do not edit the host's actual WebView2 registration to test.
