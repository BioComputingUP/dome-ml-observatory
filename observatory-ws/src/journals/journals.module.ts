import { Module } from '@nestjs/common';
import { JournalsController } from './journals.controller';
import { JournalsService } from './journals.service';
import { ContentModelModule } from '../database/content-model.module';
import { JournalTotalsModelModule } from '../database/journal-totals-model.module';

@Module({
  imports: [ContentModelModule, JournalTotalsModelModule],
  controllers: [JournalsController],
  providers: [JournalsService],
  exports: [JournalsService],
})
export class JournalsModule {}
