import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { CreateAuthorDto, UpdateAuthorDto } from '../authors/dto/authors.dto';
import { AuthorsService } from '../authors/authors.service';
import { Roles } from '../auth/decorators/roles.decorator';
import { AdjustStockDto, CreateBookDto, UpdateBookDto } from '../books/dto/books.dto';
import { BooksService } from '../books/books.service';
import { CategoriesService } from '../categories/categories.service';
import { CreateCategoryDto, UpdateCategoryDto } from '../categories/dto/categories.dto';
import { CreatePublisherDto, UpdatePublisherDto } from '../publishers/dto/publishers.dto';
import { PublishersService } from '../publishers/publishers.service';

const uuid = () => Param('id', ParseUUIDPipe);

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/books')
export class AdminBooksController {
  constructor(private readonly books: BooksService) {}

  @Post()
  create(@Body() dto: CreateBookDto) {
    return this.books.create(dto);
  }

  @Patch(':id')
  update(@uuid() id: string, @Body() dto: UpdateBookDto) {
    return this.books.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@uuid() id: string) {
    return this.books.remove(id);
  }

  @Patch(':id/stock')
  adjustStock(@uuid() id: string, @Body() dto: AdjustStockDto) {
    return this.books.adjustStock(id, dto);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/authors')
export class AdminAuthorsController {
  constructor(private readonly authors: AuthorsService) {}

  @Post()
  create(@Body() dto: CreateAuthorDto) {
    return this.authors.create(dto);
  }

  @Patch(':id')
  update(@uuid() id: string, @Body() dto: UpdateAuthorDto) {
    return this.authors.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@uuid() id: string) {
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
  create(@Body() dto: CreateCategoryDto) {
    return this.categories.create(dto);
  }

  @Patch(':id')
  update(@uuid() id: string, @Body() dto: UpdateCategoryDto) {
    return this.categories.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@uuid() id: string) {
    return this.categories.remove(id);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/publishers')
export class AdminPublishersController {
  constructor(private readonly publishers: PublishersService) {}

  @Get()
  list() {
    return this.publishers.list();
  }

  @Post()
  create(@Body() dto: CreatePublisherDto) {
    return this.publishers.create(dto);
  }

  @Patch(':id')
  update(@uuid() id: string, @Body() dto: UpdatePublisherDto) {
    return this.publishers.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@uuid() id: string) {
    return this.publishers.remove(id);
  }
}
