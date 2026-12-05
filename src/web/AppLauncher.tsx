import * as React from "react";
import "./AppLauncher.css";

// صفحة الأقسام — الكود ده من أحمد زي ما هو (4 ديسمبر 2026).
// الأيقونات الحقيقية في public/launcher-icons بنفس الأسماء دي، والاستايل في AppLauncher.css.
export interface LauncherSection {
  id: string;
  label: string;
  iconSrc: string;
  href: string;
  accent?: string;
}

export interface AppLauncherProps {
  sections?: LauncherSection[];
  onNavigate?: (section: LauncherSection) => void;
}

type LauncherLinkStyle = React.CSSProperties & {
  "--launcher-accent"?: string;
};

export const DEFAULT_SECTIONS: LauncherSection[] = [
  { id: "sales", label: "المبيعات والعملاء", iconSrc: "/launcher-icons/sales.svg", href: "#/families" },
  { id: "accounting", label: "الحسابات", iconSrc: "/launcher-icons/accounting.svg", href: "#/billing" },
  { id: "education", label: "التعليم", iconSrc: "/launcher-icons/education.svg", href: "#/teachers" },
  { id: "reports", label: "التقارير", iconSrc: "/launcher-icons/reports.svg", href: "#/reports" },
  { id: "settings", label: "الإعدادات", iconSrc: "/launcher-icons/settings.svg", href: "#/settings" },
  { id: "dashboard", label: "الداشبورد", iconSrc: "/launcher-icons/dashboard.svg", href: "#/home" },
];

export default function AppLauncher({ sections = DEFAULT_SECTIONS, onNavigate }: AppLauncherProps) {
  return (
    <div className="launcher-page" dir="rtl" lang="ar">
      <div className="launcher-content">
        <header className="launcher-heading">
          <h1 className="launcher-title">أكاديمية وحي</h1>
          <p className="launcher-hint">اختر القسم</p>
        </header>
        <nav className="launcher-grid" aria-label="الأقسام الرئيسية">
          {sections.map((section) => {
            const style: LauncherLinkStyle | undefined = section.accent ? { "--launcher-accent": section.accent } : undefined;
            return (
              <a key={section.id} className="launcher-link" href={section.href} aria-label={section.label} style={style}
                onClick={(event) => {
                  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                  onNavigate?.(section);
                }}>
                <span className="launcher-disc">
                  <img className="launcher-image" src={section.iconSrc} alt="" draggable={false} />
                </span>
                <span className="launcher-label">{section.label}</span>
              </a>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
