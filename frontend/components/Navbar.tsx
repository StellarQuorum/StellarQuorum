'use client';
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Moon, Scale, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { useWallet } from "./WalletProvider";
import AccountSwitcher from "./AccountSwitcher";
import NotificationCenter from "./NotificationCenter";
import { t } from "@/lib/i18n";

export default function Navbar() {
  const { address, pending, error, connect } = useWallet();
  const pathname = usePathname();
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  const toggleTheme = () => setTheme(resolvedTheme === "dark" ? "light" : "dark");

  return (
    <nav className="border-b border-slate-200 bg-white/90 backdrop-blur sticky top-0 z-50 transition-colors duration-150 dark:border-[#1a2535] dark:bg-[#080c10]/90">
      <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
        <Link href="/" className="flex items-center gap-2 font-bold text-lg text-blue-400 hover:text-blue-300 focus-visible:text-blue-300 transition-colors">
          <Scale size={20} />
          Quorum
        </Link>
        <div className="flex items-center gap-6 text-sm text-slate-400">
          <Link href="/proposals" className="hover:text-slate-200 hover:underline underline-offset-4 transition-colors">{t("nav.proposals")}</Link>
          <Link href="/create" className="hover:text-slate-200 hover:underline underline-offset-4 transition-colors">{t("nav.create")}</Link>
          <Link href="/delegation" className="hover:text-slate-200 hover:underline underline-offset-4 transition-colors">Delegation</Link>
          <Link href="/staking" className="hover:text-slate-200 hover:underline underline-offset-4 transition-colors">Staking</Link>
          <Link href="/admin" className="hover:text-slate-200 hover:underline underline-offset-4 transition-colors">Admin</Link>
          <Link
            href="/analytics"
            aria-current={pathname === "/analytics" ? "page" : undefined}
            className="hover:text-slate-200 hover:underline underline-offset-4 transition-colors"
          >
            Analytics
          </Link>
          <Link href="/settings" className="hover:text-slate-200 hover:underline underline-offset-4 transition-colors">{t("nav.settings")}</Link>
          {mounted && (
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={resolvedTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              title={resolvedTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              className="inline-flex size-9 items-center justify-center rounded-md border border-slate-300 text-slate-700 hover:bg-slate-100 transition-colors duration-150 dark:border-[#1e2d40] dark:text-slate-300 dark:hover:bg-[#162032]"
            >
              {resolvedTheme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
            </button>
          )}
          {address ? (
            <>
              <NotificationCenter address={address} />
              <AccountSwitcher />
            </>
          ) : (
            <button
              onClick={() => void connect()}
              disabled={pending}
              className="px-4 py-1.5 border border-blue-700 text-blue-400 hover:bg-blue-900/30 focus-visible:bg-blue-900/30 rounded-md transition-colors disabled:opacity-50"
            >
              {pending ? t("nav.connecting") : t("nav.connect")}
            </button>
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="max-w-6xl mx-auto px-6 pb-3 text-xs text-amber-400">
          {error}
        </p>
      )}
    </nav>
  );
}
