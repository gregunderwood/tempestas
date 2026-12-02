import {
  test as base,
  type APIRequestContext,
  type APIResponse,
} from '@playwright/test';

interface StackFixtures {
  stackApi: StackApi;
}

// Calls the stack's own API, outside the page, to set up and clean up what a spec needs.
export class StackApi {
  constructor(private readonly request: APIRequestContext) {}

  async get<Body>(path: string): Promise<Body> {
    return (await this.request.get(path, { failOnStatusCode: true })).json();
  }

  post(path: string, body: unknown): Promise<APIResponse> {
    return this.request.post(path, { data: body, failOnStatusCode: true });
  }

  put(path: string, body: unknown): Promise<APIResponse> {
    return this.request.put(path, { data: body, failOnStatusCode: true });
  }

  delete(path: string): Promise<APIResponse> {
    return this.request.delete(path, { failOnStatusCode: true });
  }

  postIgnoringStatus(path: string): Promise<APIResponse> {
    return this.request.post(path);
  }
}

// Worker-scoped, so a spec's beforeAll and afterAll can use it as well as its tests.
export const test = base.extend<object, StackFixtures>({
  stackApi: [
    async ({ playwright }, use, workerInfo) => {
      const request = await playwright.request.newContext({
        baseURL: workerInfo.project.use.baseURL,
      });
      await use(new StackApi(request));
      await request.dispose();
    },
    { scope: 'worker' },
  ],
});

export { expect } from '@playwright/test';
