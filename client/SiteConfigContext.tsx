import React, { createContext, useContext } from 'react';
import { DEFAULT_UI_CONFIG, type UiConfig } from './uiConfig';

const SiteConfigContext = createContext<UiConfig>(DEFAULT_UI_CONFIG);

export function SiteConfigProvider({
  value,
  children,
}: {
  value: UiConfig;
  children: React.ReactNode;
}) {
  return <SiteConfigContext.Provider value={value}>{children}</SiteConfigContext.Provider>;
}

export function useSiteConfig(): UiConfig {
  return useContext(SiteConfigContext);
}
