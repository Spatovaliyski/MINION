import type { ProjectTrait } from '@orc/contracts';

/** What gives something away about a project. `name` is what the owner and the agent read. */
interface Clue {
  name?: string;
  traits?: ProjectTrait[];
}

const npm = new Map<string, Clue>();
/** Python, PHP, Ruby, Java, .NET, Go, Rust and Dart together. */
const others = new Map<string, Clue>();
const into = (packages: Map<string, Clue>) => (names: string, clue: Clue): void => {
  for (const name of names.split(' ')) packages.set(name, clue);
};
const [js, other] = [into(npm), into(others)];
js('react react-dom', { name: 'React', traits: ['ui'] });
js('next', { name: 'Next.js', traits: ['ui', 'api'] });
js('vue', { name: 'Vue', traits: ['ui'] });
js('nuxt', { name: 'Nuxt', traits: ['ui', 'api'] });
js('svelte @sveltejs/kit', { name: 'Svelte', traits: ['ui'] });
js('@angular/core', { name: 'Angular', traits: ['ui'] });
js('solid-js', { name: 'Solid', traits: ['ui'] });
js('astro', { name: 'Astro', traits: ['ui'] });
js('tailwindcss', { name: 'Tailwind CSS', traits: ['ui'] });
js('express', { name: 'Express', traits: ['api'] });
js('fastify', { name: 'Fastify', traits: ['api'] });
js('@nestjs/core', { name: 'NestJS', traits: ['api'] });
js('hono koa', { name: 'A Node web server', traits: ['api'] });
js('graphql', { name: 'GraphQL', traits: ['api'] });
other('django', { name: 'Django', traits: ['api', 'database'] });
other('flask', { name: 'Flask', traits: ['api'] });
other('fastapi', { name: 'FastAPI', traits: ['api'] });
other('rails', { name: 'Ruby on Rails', traits: ['api', 'database'] });
other('laravel/framework', { name: 'Laravel', traits: ['api', 'database'] });
other('symfony/framework-bundle', { name: 'Symfony', traits: ['api'] });
other('org.springframework.boot spring-boot-starter spring-boot-starter-web', { name: 'Spring Boot', traits: ['api'] });
other('microsoft.net.sdk.web', { name: 'ASP.NET Core', traits: ['api'] });
other('github.com/gin-gonic/gin', { name: 'Gin', traits: ['api'] });
other('actix-web axum rocket', { name: 'A Rust web server', traits: ['api'] });
js('prisma @prisma/client', { name: 'Prisma', traits: ['database'] });
js('drizzle-orm typeorm sequelize knex pg postgres mysql mysql2 sqlite3 better-sqlite3 mongoose mongodb redis ioredis', { traits: ['database'] });
other('sqlalchemy psycopg2 psycopg psycopg2-binary asyncpg pymongo activerecord sqlx diesel gorm.io/gorm microsoft.entityframeworkcore', { traits: ['database'] });
js('@supabase/supabase-js', { name: 'Supabase', traits: ['database', 'accounts'] });
js('firebase firebase-admin', { name: 'Firebase', traits: ['database', 'accounts'] });
js('next-auth @auth/core passport @clerk/nextjs @auth0/nextjs-auth0 better-auth lucia', { traits: ['accounts'] });
other('devise django-allauth laravel/sanctum', { traits: ['accounts'] });
js('stripe @stripe/stripe-js', { name: 'Stripe', traits: ['payments'] });
other('stripe stripe/stripe-php stripe.net laravel/cashier', { name: 'Stripe', traits: ['payments'] });
js('@paddle/paddle-js @paypal/react-paypal-js braintree @adyen/api-library @lemonsqueezy/lemonsqueezy.js', { traits: ['payments'] });
js('react-native', { name: 'React Native', traits: ['mobile', 'ui'] });
js('expo', { name: 'Expo', traits: ['mobile', 'ui'] });
other('flutter', { name: 'Flutter', traits: ['mobile', 'ui'] });
js('@capacitor/core', { name: 'Capacitor', traits: ['mobile', 'ui'] });
js('electron', { name: 'Electron', traits: ['desktop', 'ui'] });
js('@tauri-apps/api', { name: 'Tauri', traits: ['desktop', 'ui'] });
other('pyqt5 pyqt6 pyside6 avalonia', { traits: ['desktop', 'ui'] });
js('phaser', { name: 'Phaser', traits: ['game', 'ui'] });
other('bevy', { name: 'Bevy', traits: ['game'] });
other('pygame', { name: 'Pygame', traits: ['game'] });
js('@anthropic-ai/sdk @anthropic-ai/claude-agent-sdk openai langchain ai @langchain/core', { name: 'AI models', traits: ['ai'] });
other('openai anthropic langchain', { name: 'AI models', traits: ['ai'] });
other('torch tensorflow transformers scikit-learn', { name: 'Machine learning', traits: ['ai', 'data'] });
other('pandas apache-airflow dbt-core pyspark polars', { traits: ['data'] });
js('vitest jest mocha @playwright/test playwright cypress', { traits: ['tests'] });
other('pytest rspec phpunit/phpunit junit xunit nunit', { traits: ['tests'] });
js('i18next react-i18next vue-i18n next-intl react-intl', { traits: ['translations'] });

/** The names have to be whole. Those of npm are often plain words, such as "next", so they count only there. */
export const clueOfPackage = (name: string, isNpm: boolean): Clue | undefined => (isNpm ? npm : others).get(name.toLowerCase());

/** Tested against each path, in lower case. */
const PATHS: [RegExp, Clue][] = [
  [/(?:^|\/)(?:dockerfile|containerfile|(?:docker-)?compose\.ya?ml)$/, { name: 'Docker', traits: ['infrastructure'] }],
  [/\.tf$/, { name: 'Terraform', traits: ['infrastructure'] }],
  [/(?:^|\/)(?:k8s|kubernetes|helm)\/|(?:^|\/)chart\.yaml$/, { name: 'Kubernetes', traits: ['infrastructure'] }],
  [/^(?:\.github\/workflows\/|\.circleci\/|\.gitlab-ci\.yml$|azure-pipelines\.yml$|jenkinsfile$)/, { traits: ['ci'] }],
  [/(?:^|\/)project\.godot$/, { name: 'Godot', traits: ['game'] }],
  [/(?:^|\/)projectsettings\/projectversion\.txt$/, { name: 'Unity', traits: ['game'] }],
  [/\.uproject$/, { name: 'Unreal Engine', traits: ['game'] }],
  [/(?:^|\/)androidmanifest\.xml$/, { name: 'Android', traits: ['mobile', 'ui'] }],
  [/\.xcodeproj\//, { name: 'Xcode', traits: ['mobile', 'ui'] }],
  [/\.(?:tsx|jsx|vue|svelte|astro|css|scss|less|html|cshtml|razor|erb|twig)$|\.blade\.php$/, { traits: ['ui'] }],
  [/(?:^|\/)(?:tests?|__tests__|spec|e2e)\/.*\.\w+$|[._](?:test|spec)\.\w+$|(?:^|\/)test_\w+\.py$/, { traits: ['tests'] }],
  [/(?:^|\/)migrations?\/|\.sql$|\.prisma$/, { traits: ['database'] }],
  [/(?:^|\/)(?:api|routes|controllers|endpoints)\//, { traits: ['api'] }],
  [/(?:^|\/)(?:auth|login|accounts|identity|signin|signup)(?:\/|\.\w+$)/, { traits: ['accounts'] }],
  [/(?:^|\/)(?:billing|payments?|checkout|subscriptions?|invoices?)(?:\/|\.\w+$)/, { traits: ['payments'] }],
  [/(?:^|\/)(?:i18n|locales?|translations?)\//, { traits: ['translations'] }],
  [/^docs?\/.*\.mdx?$/, { traits: ['docs'] }],
  [/\.ipynb$/, { traits: ['data'] }],
];

export const cluesOfPath = (path: string): Clue[] => {
  const lower = path.toLowerCase();
  return PATHS.flatMap(([pattern, clue]) => (pattern.test(lower) ? [clue] : []));
};

const WORDS: [RegExp, ProjectTrait[]][] = [
  [/\b(?:web ?site|web ?app|web ?shop|online shop|store|dashboard|landing page|front ?end|ui|page|portal|saas)\b/, ['ui']],
  [/\b(?:api|back ?end|server|service|saas)\b/, ['api']],
  [/\b(?:database|sql|postgres|saas)\b/, ['database']],
  [/\b(?:log ?in|sign ?in|sign ?up|users?|members?|customers?|saas)\b/, ['accounts']],
  [/\b(?:pay|payments?|billing|subscriptions?|checkout|invoices?|shop|store|bookings?)\b/, ['payments']],
  [/\b(?:mobile|ios|iphone|android|phone app)\b/, ['mobile', 'ui']],
  [/\b(?:desktop|windows app|mac app)\b/, ['desktop', 'ui']],
  [/\b(?:games?|roguelike|platformer|rpg|godot|unity|unreal)\b/, ['game']],
  [/\b(?:ai|llm|chat ?bot|machine learning)\b/, ['ai']],
  [/\b(?:etl|data pipeline|analytics|reports?)\b/, ['data']],
];

/** From the owner's own words, for a project that has no code yet. A rough guess: the agent does it better. */
export const traitsOfGoal = (goal: string): ProjectTrait[] => {
  const lower = goal.toLowerCase();
  return [...new Set(WORDS.flatMap(([pattern, traits]) => (pattern.test(lower) ? traits : [])))];
};
