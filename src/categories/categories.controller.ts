import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { CategoriesService } from './categories.service';

@ApiTags('categories')
@Public()
@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @ApiOperation({ summary: 'List categories / genres' })
  list() {
    return this.categories.list();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Category details' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.categories.get(id);
  }
}
