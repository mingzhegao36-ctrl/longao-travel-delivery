import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from "@/components/theme-provider"

export function ThemeToggle() {
  const { setTheme, theme } = useTheme()

  return (
    <div className="flex items-center gap-1 bg-surface-container/40 p-1 rounded-xl border border-outline-variant backdrop-blur-md">
      <button
        onClick={() => setTheme("light")}
        className={`p-2 rounded-lg transition-all ${theme === 'light' ? 'bg-electric-violet text-white shadow-lg' : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high'}`}
        title="浅色模式"
      >
        <Sun aria-hidden="true" size={18} />
      </button>
      <button
        onClick={() => setTheme("dark")}
        className={`p-2 rounded-lg transition-all ${theme === 'dark' ? 'bg-electric-violet text-white shadow-lg' : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high'}`}
        title="深色模式"
      >
        <Moon aria-hidden="true" size={18} />
      </button>
      <button
        onClick={() => setTheme("system")}
        className={`p-2 rounded-lg transition-all ${theme === 'system' ? 'bg-electric-violet text-white shadow-lg' : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high'}`}
        title="跟随系统"
      >
        <Monitor aria-hidden="true" size={18} />
      </button>
    </div>
  )
}
