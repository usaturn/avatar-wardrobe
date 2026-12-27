export type Viewport = { width: number; height: number };

type Checks<T> = {
  register(): Promise<void>;
  build(): Promise<T>;
  inspect(expected: T): Promise<void>;
  browse(viewport: Viewport, expected: T): Promise<void>;
};

type Result<T = void> = { status: "passed"; value: T } | { status: "failed"; error: unknown };

async function run<T>(check: () => Promise<T>): Promise<Result<T>> {
  try {
    return { status: "passed", value: await check() };
  } catch (error) {
    return { status: "failed", error };
  }
}

export async function measure<T>(checks: Checks<T>) {
  const register = await run(checks.register);
  const build = await run(checks.build);
  const dependent = (check: (expected: T) => Promise<void>) =>
    build.status === "passed" ? run(() => check(build.value)) : { status: "skipped" } as const;

  const inspect = await dependent(checks.inspect);
  const pc = await dependent(expected => checks.browse({ width: 1280, height: 800 }, expected));
  const mobile = await dependent(expected => checks.browse({ width: 390, height: 844 }, expected));
  const results = { register, build, inspect, pc, mobile };
  return { ok: Object.values(results).every(result => result.status === "passed"), results };
}
