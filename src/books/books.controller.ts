import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { BooksService } from './books.service';
import { ListBooksQueryDto } from './dto/books.dto';

@ApiTags('books')
@Public()
@Controller('books')
export class BooksController {
  constructor(private readonly books: BooksService) {}

  @Get()
  @ApiOperation({ summary: 'Browse and search books (pagination, sorting, filters)' })
  list(@Query() query: ListBooksQueryDto) {
    return this.books.list(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Book details' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.books.get(id);
  }
}
