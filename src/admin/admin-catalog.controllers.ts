import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Get,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { AuthorsService } from '../authors/authors.service';
import { CreateAuthorDto, UpdateAuthorDto } from '../authors/dto/authors.dto';
import { Roles } from '../auth/decorators/roles.decorator';
import { BooksService } from '../books/books.service';
import { CreateBookDto, UpdateBookDto } from '../books/dto/book-write.dto';
import { CategoriesService } from '../categories/categories.service';
import { CreateCategoryDto, UpdateCategoryDto } from '../categories/dto/categories.dto';
import { AdjustStockDto, ListInventoryQueryDto } from '../inventory/dto/inventory.dto';
import { InventoryService } from '../inventory/inventory.service';

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/books')
export class AdminBooksController {
  constructor(private readonly books: BooksService) {}

  @Post()
  @ApiOperation({ summary: 'Create a book' })
  create(@Body() dto: CreateBookDto) {
    return this.books.create(dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a book (stock is changed via /admin/inventory)' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBookDto) {
    return this.books.update(id, dto);
  }

  @HttpCode(204)
  @Delete(':id')
  @ApiOperation({ summary: 'Soft-delete a book' })
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.books.remove(id);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/authors')
export class AdminAuthorsController {
  constructor(private readonly authors: AuthorsService) {}

  @Post()
  @ApiOperation({ summary: 'Create an author' })
  create(@Body() dto: CreateAuthorDto) {
    return this.authors.create(dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update an author' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAuthorDto) {
    return this.authors.update(id, dto);
  }

  @HttpCode(204)
  @Delete(':id')
  @ApiOperation({ summary: 'Soft-delete an author' })
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.authors.remove(id);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/categories')
export class AdminCategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Post()
  @ApiOperation({ summary: 'Create a category' })
  create(@Body() dto: CreateCategoryDto) {
    return this.categories.create(dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a category' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCategoryDto) {
    return this.categories.update(id, dto);
  }

  @HttpCode(204)
  @Delete(':id')
  @ApiOperation({ summary: 'Soft-delete a category' })
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.categories.remove(id);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/inventory')
export class AdminInventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  @ApiOperation({ summary: 'Stock levels, lowest first (filter with maxStock for low stock)' })
  list(@Query() query: ListInventoryQueryDto) {
    return this.inventory.list(query);
  }

  @Patch(':bookId')
  @ApiOperation({ summary: 'Adjust stock: send exactly one of "set" or "delta"' })
  adjust(@Param('bookId', ParseUUIDPipe) bookId: string, @Body() dto: AdjustStockDto) {
    return this.inventory.adjust(bookId, dto);
  }
}
