import { Suspense } from 'react';
import { Login } from '../login';

function getEnabledProviders(): string[] {
  const providers: string[] = [];
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    providers.push('google');
  }
  if (process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) {
    providers.push('github');
  }
  return providers;
}

export default function SignInPage() {
  const providers = getEnabledProviders();

  return (
    <Suspense>
      <Login mode="signin" enabledProviders={providers as ('google' | 'github')[]} />
    </Suspense>
  );
}
