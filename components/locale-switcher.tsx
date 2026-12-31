'use client';

import { Check, Languages } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { useI18n } from './locale-provider';

export function LocaleSwitcher() {
  const { locale, locales, setLocale, t } = useI18n();
  const current = locales.find((item) => item.code === locale);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          id="locale-switcher-trigger"
          variant="outline"
          size="sm"
          className="rounded-full gap-2 text-gray-700"
          aria-label={t('nav.language')}
        >
          <Languages className="h-4 w-4" aria-hidden="true" />
          <span>{current?.nativeLabel ?? current?.label ?? locale}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        id="locale-switcher-menu"
        aria-labelledby="locale-switcher-trigger"
        align="end"
        className="min-w-[140px]"
      >
        {locales.map((item) => (
          <DropdownMenuItem
            key={item.code}
            onSelect={() => setLocale(item.code)}
            className="cursor-pointer flex items-center justify-between gap-4"
          >
            <span>{item.nativeLabel || item.label}</span>
            {locale === item.code && (
              <Check className="h-4 w-4 text-orange-500" aria-hidden="true" />
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
