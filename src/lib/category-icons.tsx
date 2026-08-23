import {
  Bus,
  Coffee,
  Fuel,
  GraduationCap,
  HeartPulse,
  Home,
  PartyPopper,
  Repeat,
  ShoppingCart,
  Sparkles,
  Wallet,
  type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  Mercado: ShoppingCart,
  Transporte: Bus,
  Moradia: Home,
  Alimentação: Coffee,
  Saúde: HeartPulse,
  Lazer: PartyPopper,
  Educação: GraduationCap,
  Assinaturas: Repeat,
  Combustível: Fuel,
  Salário: Wallet,
  Outros: Sparkles,
};

export function categoryIcon(category: string): LucideIcon {
  return ICONS[category] ?? Sparkles;
}

export function CategoryIcon({ category, className }: { category: string; className?: string }) {
  const Icon = categoryIcon(category);
  return <Icon className={className} aria-hidden />;
}
