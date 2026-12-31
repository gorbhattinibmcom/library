import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { AuthorsService } from './authors.service';
import { ListAuthorsQueryDto } from './dto/authors.dto';

@ApiTags('authors')
@Public()
@Controller('authors')
export class AuthorsController {
  constructor(private readonly authors: AuthorsService) {}

  @Get()
  @ApiOperation({ summary: 'List authors' })
  list(@Query() query: ListAuthorsQueryDto) {
    return this.authors.list(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Author details' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.authors.get(id);
  }
}
