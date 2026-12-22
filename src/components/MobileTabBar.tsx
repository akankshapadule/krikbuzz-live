import { Home, MessageSquare, Radio, Target, Tv } from 'lucide-react';
import type { PageRoute } from '../types/contract';

interface MobileTabBarProps {
  route: PageRoute;
  onNavigate: (route: PageRoute) => void;
}

const MOBILE_ITEMS: Array<{ id: PageRoute; label: string; icon: typeof Home }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'matches', label: 'Matches', icon: Tv },
  { id: 'match', label: 'Live', icon: Radio },
  { id: 'predictions', label: 'Predict', icon: Target },
  { id: 'community', label: 'Chat', icon: MessageSquare },
];

/**
 * Mobile thumb-zone bottom bar. Combined height with 56px mobile header is 112px
 * (~13.2% of an 844px mobile viewport), within the <=15% sticky surface cap.
 */
export function MobileTabBar({ route, onNavigate }: MobileTabBarProps) {
  return (
    <nav
      aria-label="Mobile quick navigation"
      className="lg:hidden fixed bottom-0 inset-x-0 z-40 h-[56px] pb-safe bg-[#0B0F17]/95 backdrop-blur-md border-t border-slate-400/15"
    >
      <div className="grid grid-cols-5 h-full">
        {MOBILE_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = route === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                active ? 'text-[#22C55E]' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="w-[18px] h-[18px]" aria-hidden="true" />
              <span className="text-[10px] font-medium leading-none whitespace-nowrap">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
