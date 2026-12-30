using System.ComponentModel;
using System.Security;
using System.Security.Principal;

namespace BetterGI.LoginSetup;

/// <summary>Only an explicit, interactive launch can provision this credential.</summary>
internal static class Program
{
    /// <summary>Verify one password, show the result and return without connecting.</summary>
    private static int Main(string[] args)
    {
        if (args.Length != 0 || Console.IsInputRedirected || Console.IsOutputRedirected)
            return 1;

        Console.Title = "Set up BetterGI RDP login";
        using var owner = WindowsIdentity.GetCurrent();
        Console.WriteLine($"""
            Set up unattended BetterGI on {Environment.MachineName}

            Windows will verify the password for {owner.Name}.
            Use your Windows account password. A Windows Hello PIN won't work here.

            BetterGI will keep this login in Windows Credential Manager.
            Your original saved entry will stay as it is.

            Press Enter to verify. Escape cancels.

            """);

        int result = 1;
        try
        {
            Console.Write("Windows password   ");
            using (var password = new SecureString())
            {
                if (!ReadPassword(password)) return 1;
                if (password.Length == 0) throw new ArgumentException();
                Console.WriteLine("Verifying with Windows…");
                VerifiedLogin.Save(owner, password);
            }

            Console.WriteLine("Verified and saved. BetterGI can now use this login.");
            result = 0;
        }
        catch (Win32Exception error) when (error.NativeErrorCode == 1326)
        {
            Console.WriteLine("Windows rejected that password for the account shown above.");
            Console.WriteLine("Check the keyboard layout and Caps Lock before trying again.");
            Console.WriteLine("Nothing was saved.");
        }
        catch (Win32Exception error)
        {
            Console.WriteLine($"Windows returned error {error.NativeErrorCode}.");
            Console.WriteLine(error.Message);
        }
        catch (ArgumentException)
        {
            Console.WriteLine("Enter a password between 1 and 1,280 characters. Nothing was saved.");
        }
        catch (Exception)
        {
            // Error details could pertain to credential input. Do not echo them.
            Console.WriteLine("Couldn't verify and save this login. The original entry is unchanged.");
        }

        Console.WriteLine();
        Console.WriteLine("Press any key to close this window.");
        Console.ReadKey(intercept: true);
        return result;
    }

    /// <summary>Mask input and avoid constructing a managed plaintext password string.</summary>
    private static bool ReadPassword(SecureString secret)
    {
        while (true)
        {
            var key = Console.ReadKey(intercept: true);
            switch (key.Key)
            {
                case ConsoleKey.Escape:
                    return false;
                case ConsoleKey.Enter:
                    Console.WriteLine();
                    secret.MakeReadOnly();
                    return true;
                case ConsoleKey.Backspace:
                    if (secret.Length > 0)
                    {
                        secret.RemoveAt(secret.Length - 1);
                        Console.Write("\b \b");
                    }
                    break;
                default:
                    if (!char.IsControl(key.KeyChar))
                    {
                        secret.AppendChar(key.KeyChar);
                        Console.Write('*');
                    }
                    break;
            }
        }
    }
}
