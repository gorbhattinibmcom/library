import { Module } from '@nestjs/common';
import { AuthorsModule } from '../authors/authors.module';
import { BooksModule } from '../books/books.module';
import { CategoriesModule } from '../categories/categories.module';
import { InventoryModule } from '../inventory/inventory.module';
import { OrdersModule } from '../orders/orders.module';
import {
  AdminAuthorsController,
  AdminBooksController,
  AdminCategoriesController,
  AdminInventoryController,
} from './admin-catalog.controllers';
import { AdminOrdersController } from './admin-orders.controller';

@Module({
  imports: [BooksModule, AuthorsModule, CategoriesModule, InventoryModule, OrdersModule],
  controllers: [
    AdminBooksController,
    AdminAuthorsController,
    AdminCategoriesController,
    AdminInventoryController,
    AdminOrdersController,
  ],
})
export class AdminModule {}
