import { createPerformanceWorkspaceRoute } from "../infrastructure/identity-runtime";
import { performanceHandlers } from "./handlers";

type RouteContext = { params: Promise<{ workspaceId: string; id?: string }> };
type OneArgHandler = (request: Request) => Promise<Response>;
type IdHandler = (request: Request, id: string) => Promise<Response>;
type RouteHandler = (request: Request, id?: string) => Promise<Response>;
export function performanceWorkspaceRoute(
  handler: OneArgHandler,
  mutation: boolean,
): (request: Request, route: RouteContext) => Promise<Response>;
export function performanceWorkspaceRoute(
  handler: IdHandler,
  mutation: boolean,
  withId: true,
): (request: Request, route: RouteContext) => Promise<Response>;
export function performanceWorkspaceRoute(
  handler: OneArgHandler | IdHandler,
  mutation: boolean,
  withId = false,
) {
  return async (request: Request, route: RouteContext): Promise<Response> => {
    const params = await route.params;
    return createPerformanceWorkspaceRoute({
      handler: handler as RouteHandler,
      mutation,
      id: withId ? params.id : undefined,
    })(request, params.workspaceId.toLowerCase());
  };
}
export const workspacePerformanceHandlers = performanceHandlers;
