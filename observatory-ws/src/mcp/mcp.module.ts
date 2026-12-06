import { Module } from '@nestjs/common';
import { RecordsModule } from '../records/records.module';
import { StatsModule } from '../stats/stats.module';
import { FacetsModule } from '../facets/facets.module';
import { JournalsModule } from '../journals/journals.module';
import { InsightsModule } from '../insights/insights.module';
import { McpController } from './mcp.controller';

@Module({
  imports: [RecordsModule, StatsModule, FacetsModule, JournalsModule, InsightsModule],
  controllers: [McpController],
})
export class McpModule {}
