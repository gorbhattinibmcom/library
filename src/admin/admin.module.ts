import { Module } from '@nestjs/common';
import { AuthorsModule } from '../authors/authors.module';
import { BooksModule } from '../books/books.module';
import { CategoriesModule } from '../categories/categories.module';
import { OrdersModule } from '../orders/orders.module';
import { PublishersModule } from '../publishers/publishers.module';
import {
  AdminAuthorsController,
  AdminBooksController,
  AdminCategoriesController,
  AdminPublishersController,
} from './admin-catalog.controllers';
import { AdminOrdersController } from './admin-orders.controller';

@Module({
  imports: [BooksModule, AuthorsModule, CategoriesModule, PublishersModule, OrdersModule],
  controllers: [
    AdminBooksController,
    AdminAuthorsController,
    AdminCategoriesController,
    AdminPublishersController,
    AdminOrdersController,
  ],
})
export class AdminModule {}
