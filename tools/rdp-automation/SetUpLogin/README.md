# Unattended sign-in for BetterGI RDP

If Windows can sign in automatically, keep using that mode. Use this setup
when Windows rejects the automatic sign-in and you want to keep BetterGI's
original saved login unchanged.

## On SIREN

1. Open **Set up BetterGI RDP login** on the desktop.
2. Check the Windows account printed in the window.
3. Enter that account's Windows password and press Enter.
   A Windows Hello PIN does not work. Escape cancels.
4. Close the window when it says **Verified and saved**.

If Windows rejects the password, nothing is saved. Each launch makes at
most one verification attempt.

The verified entry lives in Windows Credential Manager, under
`BetterGI/VerifiedRdp/` followed by the account's SID. Only the password
for that exact account is accepted. The setup tool doesn't change the
Windows password or require administrator rights. To forget this login,
remove just that entry in Credential Manager.

## Configuring a new portable build

Set both `unattendedWindowsSignIn` and `useVerifiedWindowsSignIn` to
`true` in `childSessionConfig`. Leave `useSavedWindowsSignIn` off.
In that mode BetterGI stops on a missing credential, mismatched account
or failed sign-in. It never opens a password dialog during startup.

To publish the setup tool with its own .NET runtime, run this command
from this directory. Give the user a shortcut that points directly to
`BetterGI.LoginSetup.exe` in the output folder.

```powershell
dotnet publish BetterGI.LoginSetup.csproj -c Release -r win-x64 --self-contained
```
