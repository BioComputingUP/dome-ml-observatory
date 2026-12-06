import { All, Controller, HttpCode, Logger, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiExcludeEndpoint,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { AppConfig } from '../config/configuration';
import { RecordsService } from '../records/records.service';
import { StatsService } from '../stats/stats.service';
import { FacetsService } from '../facets/facets.service';
import { JournalsService } from '../journals/journals.service';
import { InsightsService } from '../insights/insights.service';
import { buildMcpServer, McpDeps } from './mcp-server';

export const MCP_SERVER_VERSION = '1.0.0';

/**
 * The Model Context Protocol endpoint, at /api/mcp (Streamable HTTP transport).
 *
 * Stateless, and every reply is plain JSON: no session ids, no server-sent events, no long-lived
 * connection. Each POST builds its own server and transport, answers, and is done. That keeps it
 * working through the UI's nginx and the host's own proxy as they are configured today -- nothing
 * there buffers or times out a request that finishes like any other /api call.
 *
 * Only the 'mcp' rate-limit bucket applies, so agent traffic never spends the website's.
 */
@SkipThrottle({ default: true, export: true, oai: true })
@ApiTags('mcp')
@ApiTooManyRequestsResponse({ description: 'Rate limit exceeded -- back off and retry.' })
@Controller('mcp')
export class McpController {
  private readonly logger = new Logger(McpController.name);
  private readonly deps: McpDeps;

  constructor(
    records: RecordsService,
    stats: StatsService,
    facets: FacetsService,
    journals: JournalsService,
    insights: InsightsService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.deps = {
      records,
      stats,
      facets,
      journals,
      insights,
      publicOrigin: config.get('publicOrigin', { infer: true }),
      version: MCP_SERVER_VERSION,
    };
  }

  @Post()
  @ApiOperation({
    summary:
      'Model Context Protocol (Streamable HTTP, stateless, JSON responses). Tools: search_papers, ' +
      'get_paper, corpus_stats, facet_values, list_journals, journal_detail, data_resource.',
  })
  async handle(@Req() req: Request, @Res() res: Response): Promise<void> {
    const server = buildMcpServer(this.deps);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      this.logger.error(`MCP request failed: ${String(err)}`);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        });
      }
    }
  }

  /** No session to stream into or end: GET and DELETE have nothing to do in stateless mode. */
  @All()
  @HttpCode(405)
  @ApiExcludeEndpoint()
  notAllowed(@Res({ passthrough: true }) res: Response): object {
    res.setHeader('Allow', 'POST');
    return {
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed. Send MCP requests as POST.' },
      id: null,
    };
  }
}
