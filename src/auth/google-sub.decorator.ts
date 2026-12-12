import {
  createParamDecorator,
  type ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export const GoogleSub = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const request: unknown = ctx.switchToHttp().getRequest();
    if (!isRecord(request) || !isRecord(request['user'])) {
      throw new UnauthorizedException('Missing Google session.');
    }
    const sub = request['user']['sub'];
    if (typeof sub !== 'string' || sub.trim().length === 0) {
      throw new UnauthorizedException('Missing Google session.');
    }
    return sub;
  },
);
