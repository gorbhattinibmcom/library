import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { BooksController } from './books.controller';
import { BooksService } from './books.service';

@Module({
  imports: [InventoryModule],
  controllers: [BooksController],
  providers: [BooksService],
  exports: [BooksService],
})
export class BooksModule {}
